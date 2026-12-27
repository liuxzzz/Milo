import assert from "node:assert/strict";
import test from "node:test";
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

function ledgerFixture(catalog?: (params: unknown) => unknown) {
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

test("HTTP authentication and transport errors expose only the sanitized public errors", async () => {
  const unauthorized: typeof fetch = () =>
    Promise.resolve(
      new Response(privateLabel, {
        status: 401,
        headers: { "www-authenticate": "Bearer" },
      })
    );
  const upstreamTimeout: typeof fetch = () =>
    Promise.reject(new DOMException(privateLabel, "TimeoutError"));
  const cases = [
    [true, unauthorized],
    [false, upstreamTimeout],
  ] as const;
  await Promise.all(
    cases.map(([expected, request]) =>
      assert.rejects(
        fetchLedgerHoldings(fixtureToken, request),
        (error: unknown) => {
          assert.ok(error instanceof LedgerConnectionError);
          assert.equal(error.unauthorized, expected);
          assert.ok(!error.message.includes(privateLabel));
          assert.ok(!error.message.includes(fixtureToken));
          return true;
        }
      )
    )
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
