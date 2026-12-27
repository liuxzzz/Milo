import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { ledgerMcpEndpoint } from "@milo/connectors/ledger";
import { createDatabase } from "@milo/db";
import { POST as history } from "../app/api/ledger/history/route";
import { POST as holdings } from "../app/api/ledger/import/route";

const origin = "http://localhost:3000";
const month = "2026-01";
const privateData = /private-|000001/u;
const readSnapshot = /^select .*ledger_account_imports/iu;
const token = "private-test-bearer";
const fundKey = "private-account";
const account = { fundKey, manualId: "", rzrqFundKey: "" };
const directory = {
  name: "promptAccountSelection",
  arguments: { scope: "all" },
};
const row = {
  entryDate: "20260112",
  opName: "买入",
  entryCount: "100",
  stockCode: "000001",
  remark: "private-trade",
};
const count = "100";
const money = (page: string) => ({
  name: "queryMoneyHistory",
  arguments: {
    ...account,
    page,
    count,
    startDate: "2026-01-01",
    endDate: "2026-01-31",
  },
});

function toolResult(name: string, args: unknown) {
  switch (name) {
    case directory.name:
      return { fund_key: [{ id: fundKey, name: "private-directory" }] };
    case "queryMoneyHistory": {
      assert.ok(args && typeof args === "object" && "page" in args);
      const { page } = args;
      const list =
        page === "1"
          ? Array.from({ length: 100 }, () => row)
          : [{ ...row, complete: false }];
      return { fundKey, page, count, maxPage: "2", list };
    }
    case "queryStockPosition":
      return {
        fundKey,
        holdings: [
          {
            stockCode: row.stockCode,
            holdQuantity: "100",
            fundKey: "private-other",
          },
        ],
      };
    default:
      throw new Error("Unexpected ledger tool");
  }
}

// The SDK catches transport errors, so verify the observed calls outside fetch.
function mockLedger(t: TestContext) {
  const calls: unknown[] = [];
  const requests: Request[] = [];
  const transport: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    requests.push(request);
    if (request.method === "GET") {
      return new Response(null, { status: 405 });
    }
    const rpc: unknown = await request.json();
    assert.ok(rpc && typeof rpc === "object" && "method" in rpc);
    if (rpc.method === "notifications/initialized") {
      return new Response(null, { status: 202 });
    }
    assert.ok("id" in rpc);
    const envelope = { jsonrpc: "2.0", id: rpc.id };
    const reply = (result: unknown) => Response.json({ ...envelope, result });
    switch (rpc.method) {
      case "server/discover":
        return Response.json({
          ...envelope,
          error: { code: -32_601, message: "Method not found" },
        });
      case "initialize":
        return reply({
          protocolVersion: "2025-03-26",
          capabilities: { tools: {} },
          serverInfo: { name: "fixture", version: "1.0" },
        });
      case "tools/call": {
        assert.ok("params" in rpc);
        const { params } = rpc;
        calls.push(params);
        assert.ok(
          params &&
            typeof params === "object" &&
            "name" in params &&
            typeof params.name === "string" &&
            "arguments" in params
        );
        return reply({
          content: [],
          structuredContent: toolResult(params.name, params.arguments),
        });
      }
      default:
        throw new Error("Unexpected MCP message");
    }
  };
  t.mock.method(globalThis, "fetch", transport);
  t.after(() => {
    for (const request of requests) {
      assert.equal(request.url, ledgerMcpEndpoint);
      assert.equal(request.headers.get("authorization"), `Bearer ${token}`);
    }
  });
  return { calls, requests };
}

function guard(t: TestContext) {
  t.mock.property(process, "env", {
    NODE_ENV: "test",
    MILO_LEDGER_ACCESS_TOKEN: token,
  });
  const ledger = mockLedger(t);
  const local = createDatabase({
    connectionString: "postgresql://127.0.0.1:1/guard_test",
  });
  const runtime = globalThis as typeof globalThis & {
    miloLedgerDb?: typeof local | undefined;
  };
  const previous = runtime.miloLedgerDb;
  runtime.miloLedgerDb = local;
  const connect = t.mock.method(local.pool, "connect", () => {
    throw new Error("Unexpected transaction");
  });
  const queries: string[] = [];
  t.mock.method(local.pool, "query", ({ text }: { text: string }) => {
    queries.push(text);
    // Read the previous successful import without opening a PostgreSQL socket.
    const previousRow = [
      "2026-02-01T00:00:00.000Z",
      "ths",
      "fund_key:private-account",
      "private-directory",
      null,
      null,
      [],
      null,
    ];
    return Promise.resolve({ rows: [previousRow] });
  });
  t.after(async () => {
    runtime.miloLedgerDb = previous;
    await local.close();
  });
  return { ...ledger, queries, connect };
}

async function rejected(t: TestContext, path: "history" | "import") {
  const { calls, requests, queries, connect } = guard(t);
  const handler = path === "history" ? history : holdings;
  const post = (from: string) =>
    handler(
      new Request(`${origin}/api/ledger/${path}`, {
        method: "POST",
        headers: { origin: from, "content-type": "application/json" },
        ...(path === "history" && {
          body: JSON.stringify({ month, expectedRevision: randomUUID() }),
        }),
      })
    );
  assert.equal((await post("https://outside.invalid")).status, 403);
  assert.equal(requests.length, 0);
  assert.deepEqual(queries, []);
  assert.equal(connect.mock.callCount(), 0);
  const response = await post(origin);
  assert.equal(connect.mock.callCount(), 0, "unexpected write transaction");
  assert.equal(response.status, 502);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  const body: unknown = await response.json();
  assert.partialDeepStrictEqual(body, {
    error: { code: "ledger_import_failed" },
  });
  assert.doesNotMatch(JSON.stringify(body), privateData);
  return { calls, queries };
}

test("an incomplete trade on a valid second page stops monthly sync before publication", async (t) => {
  const { calls, queries } = await rejected(t, "history");
  assert.deepEqual(calls, [directory, money("1"), money("2")]);
  assert.deepEqual(queries, []);
});

test("a holding from another account cannot replace the current snapshot", async (t) => {
  const { calls, queries } = await rejected(t, "import");
  assert.deepEqual(calls, [
    directory,
    { name: "queryStockPosition", arguments: account },
  ]);
  assert.equal(queries.length, 1);
  assert.match(queries[0] ?? "", readSnapshot);
});
