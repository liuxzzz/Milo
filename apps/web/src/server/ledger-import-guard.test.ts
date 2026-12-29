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
const accountDetails = /ledger_accounts|holdings|external_id|total_asset/iu;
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

const books = { fund_key: [{ id: fundKey, name: "private-directory" }] };
const header = { fundKey, count, maxPage: "2" };
const first = {
  ...header,
  page: "1",
  list: Array.from({ length: 100 }, () => row),
};
const second = { ...header, page: "2", list: [row] };
const holding = { stockCode: row.stockCode, holdQuantity: "100" };
const forged = { reason: "account_mismatch", message: "private-message" };
type ToolReply = Record<string, unknown> | number | Error;

// The SDK catches transport errors, so verify the observed calls outside fetch.
function mockLedger(t: TestContext, replies: ToolReply[]) {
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
        const result = replies[calls.length];
        calls.push(rpc.params);
        if (typeof result === "number") {
          return Response.json(forged, { status: result });
        }
        if (result instanceof Error) {
          throw result;
        }
        assert.ok(result);
        return reply({ content: [], structuredContent: result });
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

function guard(t: TestContext, replies: ToolReply[]) {
  t.mock.property(process, "env", {
    NODE_ENV: "test",
    MILO_LEDGER_ACCESS_TOKEN: token,
  });
  const ledger = mockLedger(t, replies);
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
    const previousRow = ["2026-02-01T00:00:00.000Z", "ths"];
    return Promise.resolve({ rows: [previousRow] });
  });
  t.after(async () => {
    runtime.miloLedgerDb = previous;
    await local.close();
  });
  return { ...ledger, queries, connect };
}

async function rejected(
  t: TestContext,
  path: "history" | "import",
  replies: ToolReply[],
  expected: unknown[],
  reason: string | null
) {
  const { calls, requests, queries, connect } = guard(t, replies);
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
  assert.deepEqual(calls, expected);
  if (path === "history") {
    assert.deepEqual(queries, []);
  } else {
    assert.equal(queries.length, 1);
    assert.match(queries[0] ?? "", readSnapshot);
    assert.doesNotMatch(queries[0] ?? "", accountDetails);
  }
  assert.equal(response.status, reason ? 502 : 401);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  const body: unknown = await response.json();
  assert.doesNotMatch(JSON.stringify(body), privateData);
  assert.ok(body && typeof body === "object" && "error" in body);
  const { error } = body;
  assert.ok(error && typeof error === "object" && "code" in error);
  assert.equal(
    error.code,
    reason ? "ledger_import_failed" : "ledger_unauthorized"
  );
  assert.equal("reason" in error ? error.reason : null, reason);
}

for (const [reason, patch] of [
  ["incomplete", { list: [{ ...row, complete: false }] }],
  ["pagination", { page: "1" }],
  ["period_mismatch", { endDate: "2026-01-30" }],
] as const) {
  test(`history stops on page two with ${reason} before publication`, (t) =>
    rejected(
      t,
      "history",
      [books, first, { ...second, ...patch }],
      [directory, money("1"), money("2")],
      reason
    ));
}

for (const [reason, patch] of [
  ["account_mismatch", { fundKey: "private-other" }],
  ["currency_mismatch", { currency: "USD", currencyCode: "CNY" }],
  ["position_mismatch", { holdQuantity: "0", marketValue: "900" }],
  ["invalid_data", { holdQuantity: "private-value" }],
] as const) {
  test(`holdings reject ${reason} before replacing the snapshot`, (t) =>
    rejected(
      t,
      "import",
      [books, { fundKey, holdings: [{ ...holding, ...patch }] }],
      [directory, { name: "queryStockPosition", arguments: account }],
      reason
    ));
}

test("a closing directory time cannot turn intraday holdings into a closing snapshot", (t) =>
  rejected(
    t,
    "import",
    [
      {
        fund_key: [
          { ...books.fund_key[0], lastSyncTime: "2026-01-30 15:30:00" },
        ],
      },
      { fundKey, lastSyncTime: "2026-01-30 14:30:00", holdings: [holding] },
    ],
    [directory, { name: "queryStockPosition", arguments: account }],
    "period_mismatch"
  ));

test("a zero-share fund with market value aborts the entire stock and fund import", (t) =>
  rejected(
    t,
    "import",
    [
      {
        ...books,
        cust_id: [{ id: "private-fund", name: "private-fund-name" }],
      },
      { fundKey, holdings: [holding] },
      {
        funds: {
          columns: ["fundcode", "fundcount", "fundvalue"],
          rows: [["000001", "0", "21"]],
        },
      },
    ],
    [
      directory,
      { name: "queryStockPosition", arguments: account },
      {
        name: "queryFundAccount",
        arguments: { fundId: "", custId: "private-fund" },
      },
    ],
    "position_mismatch"
  ));

for (const [status, reason] of [
  [429, "rate_limited"],
  [504, "timeout"],
  [401, null],
  [403, null],
  [500, "unavailable"],
] as const) {
  test(`HTTP ${status} uses a local error classification regardless of upstream content`, (t) =>
    rejected(t, "history", [status], [directory], reason));
}

test("a transport exception cannot supply its own failure reason", (t) =>
  rejected(
    t,
    "import",
    [Object.assign(new Error(token), { reason: forged.reason })],
    [directory],
    "unavailable"
  ));
