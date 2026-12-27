import assert from "node:assert/strict";
import test from "node:test";
import { SdkError, SdkErrorCode } from "@modelcontextprotocol/client";
import { z } from "zod";
import {
  fetchLedgerHoldings,
  LedgerConnectionError,
  ledgerMcpEndpoint,
  listLedgerTools,
} from "./ledger.js";

const fixtureToken = "test-only-bearer";
const privateLabel = "private-fixture-data";
const readTools = [
  "promptAccountSelection",
  "queryStockPosition",
  "queryFundAccount",
];

function jsonRpc(
  id: number | string | undefined,
  result: unknown,
  asStream = false
) {
  const body = { jsonrpc: "2.0", id, result };
  return asStream
    ? new Response(`event: message\ndata: ${JSON.stringify(body)}\n\n`, {
        headers: { "content-type": "text/event-stream" },
      })
    : Response.json(body);
}

const fixtureMessage = z.object({
  id: z.union([z.number(), z.string()]).optional(),
  method: z.string(),
  params: z.unknown().optional(),
});
const toolCall = z.object({
  name: z.string(),
  arguments: z.record(z.string(), z.string()),
});

function ledgerFixture(
  catalog?: (params: unknown) => unknown,
  positionResult?: unknown
) {
  const requests: string[] = [];
  const called: string[] = [];
  const request: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    assert.equal(req.url, ledgerMcpEndpoint);
    assert.equal(req.headers.get("authorization"), `Bearer ${fixtureToken}`);
    if (req.method === "GET") {
      // Optional, long-lived server notifications are not required for imports.
      return new Response(null, { status: 405 });
    }
    assert.equal(req.method, "POST");
    const rpc = fixtureMessage.parse(await req.json());
    requests.push(rpc.method);
    switch (rpc.method) {
      case "server/discover":
        return Response.json({
          jsonrpc: "2.0",
          id: rpc.id,
          error: { code: -32_601, message: "Method not found" },
        });
      case "initialize":
        return jsonRpc(rpc.id, {
          protocolVersion: "2025-03-26",
          capabilities: { tools: {} },
          serverInfo: { name: "fixture", version: "1.0" },
        });
      case "notifications/initialized":
        return new Response(null, { status: 202 });
      case "tools/list":
        if (catalog) {
          return jsonRpc(rpc.id, catalog(rpc.params));
        }
        return jsonRpc(rpc.id, {
          tools: readTools.map((name) => ({
            name,
            inputSchema: { type: "object" },
          })),
        });
      case "tools/call": {
        const params = toolCall.parse(rpc.params);
        called.push(params.name);
        if (params.name === "promptAccountSelection") {
          assert.deepEqual(params.arguments, { scope: "all" });
          const accounts = {
            fund_key: [{ id: "test-id", name: "测试账户" }],
            rzrq_fund_key: [],
            manual_id: [],
            fund_id: [],
            cust_id: [],
          };
          return jsonRpc(
            rpc.id,
            { content: [{ type: "text", text: JSON.stringify(accounts) }] },
            true
          );
        }
        assert.equal(params.name, "queryStockPosition");
        assert.equal(params.arguments.fundKey, "test-id");
        if (positionResult instanceof Response) {
          return positionResult;
        }
        if (positionResult !== undefined) {
          return jsonRpc(rpc.id, positionResult);
        }
        return jsonRpc(rpc.id, {
          content: [],
          structuredContent: {
            holdings: [
              {
                stockCode: "000001",
                holdQuantity: "12.5",
                marketValue: "123.4500",
              },
            ],
          },
        });
      }
      default:
        throw new Error("Unexpected MCP message");
    }
  };
  return { request, requests, called };
}

test("SDK connects to the official MCP transport and reads current positions from text and structured results", async () => {
  const service = ledgerFixture();
  const results = await fetchLedgerHoldings(fixtureToken, service.request);
  assert.ok(service.requests.includes("initialize"));
  assert.ok(service.requests.includes("notifications/initialized"));
  assert.deepEqual(service.called, [
    "promptAccountSelection",
    "queryStockPosition",
  ]);
  assert.deepEqual(results[0]?.holdings, [
    {
      symbol: "000001",
      quantity: "12.5",
      marketValue: "123.4500",
      name: null,
      currency: null,
    },
  ]);
});

const privateMessage = `${privateLabel} ${fixtureToken} 401 408 429 timeout`;

function rejectsRead(
  request: typeof fetch,
  reason: LedgerConnectionError["reason"],
  unauthorized = false
) {
  return assert.rejects(
    fetchLedgerHoldings(fixtureToken, request),
    (error: unknown) => {
      assert.ok(error instanceof LedgerConnectionError);
      assert.equal(
        error.message,
        unauthorized ? "投资记账本需要重新授权" : "无法取得完整账本数据"
      );
      assert.equal(error.cause, undefined);
      assert.deepEqual({ ...error }, { unauthorized, reason });
      return true;
    }
  );
}

test("HTTP failures use status codes, never a private response body's claims about authorization or rate limits", async () => {
  const cases = [
    [401, "unavailable", true],
    [403, "unavailable", true],
    [408, "timeout", false],
    [429, "rate_limited", false],
    [504, "timeout", false],
    [500, "unavailable", false],
  ] as const;
  await Promise.all(
    cases.map(([status, reason, unauthorized]) => {
      const request: typeof fetch = () =>
        Promise.resolve(
          new Response(privateMessage, {
            status,
            headers: { "www-authenticate": "Bearer" },
          })
        );
      return rejectsRead(request, reason, unauthorized);
    })
  );
});

test("transport and SDK timeouts are distinguished from generic failures with similar messages", async () => {
  const timeout = new DOMException(privateMessage, "TimeoutError");
  const expired = new SdkError(SdkErrorCode.RequestTimeout, privateMessage);
  await Promise.all([
    rejectsRead(() => Promise.reject(timeout), "timeout"),
    rejectsRead(() => Promise.reject(expired), "timeout"),
    rejectsRead(() => Promise.reject(new Error(privateMessage)), "unavailable"),
  ]);
});

test("tool failures, malformed text and invalid structured data discard the read without disclosing provider data", async () => {
  const content = [{ type: "text", text: privateMessage }];
  const cases = [
    [new Response(privateMessage, { status: 408 }), "timeout"],
    [new Response(privateMessage, { status: 429 }), "rate_limited"],
    [
      { isError: true, content, structuredContent: { holdings: [] } },
      "unavailable",
    ],
    [{ content }, "invalid_data"],
    [{ content: [{ type: "text", text: [privateMessage] }] }, "invalid_data"],
    [
      { content, structuredContent: { holdings: [], fundKey: privateLabel } },
      "account_mismatch",
    ],
    [
      { content, structuredContent: { holdings: [], complete: false } },
      "incomplete",
    ],
  ] as const;
  await Promise.all(
    cases.map(async ([result, reason]) => {
      const fixture = ledgerFixture(undefined, result);
      await rejectsRead(fixture.request, reason);
      assert.deepEqual(fixture.called, [
        "promptAccountSelection",
        "queryStockPosition",
      ]);
    })
  );
});

test("catalog discovery follows cursors, strips examples and invokes no account tools", async () => {
  const fixture = ledgerFixture((params) => {
    const next = Boolean(
      params && typeof params === "object" && "cursor" in params
    );
    return {
      tools: [
        {
          name: next ? "second" : "first",
          description: privateLabel,
          inputSchema: {
            type: "object",
            properties: {
              month: { type: "string", default: privateLabel },
              extra: { type: "number" },
            },
            required: ["month"],
          },
        },
      ],
      ...(next ? {} : { nextCursor: "next" }),
    };
  });
  const parameters = [
    { name: "month", type: "string", required: true },
    { name: "extra", type: "number", required: false },
  ];
  assert.deepEqual(await listLedgerTools(fixtureToken, fixture.request), [
    { name: "first", parameters },
    { name: "second", parameters },
  ]);
  assert.deepEqual(fixture.called, []);
  const repeated = ledgerFixture(() => ({ tools: [], nextCursor: "again" }));
  // The SDK stops walking when a server repeats an identical page and cursor.
  assert.deepEqual(await listLedgerTools(fixtureToken, repeated.request), []);
  assert.equal(
    repeated.requests.filter((method) => method === "tools/list").length,
    2
  );
});
