import assert from "node:assert/strict";
import test from "node:test";
import { createDeepSeekChat } from "@milo/agent";
import type { ChatRequest, LedgerAccountList } from "@milo/contracts";
import { answerFromSnapshot } from "./holdings-reply.js";

const snapshot: LedgerAccountList = {
  source: "ths",
  importedAt: "2026-10-23T08:45:00Z",
  accounts: [
    {
      externalId: "fund_key:private-id",
      name: "private-name",
      sourceAsOf: "2026-10-22",
      holdingsImported: true,
      currency: "CNY",
      holdings: [
        {
          name: "样例甲",
          symbol: "AAA",
          quantity: "10",
          marketValue: "30",
          currency: "CNY",
        },
        {
          name: "样例乙",
          symbol: "BBB",
          quantity: "40",
          marketValue: "170",
          currency: "CNY",
        },
        {
          name: "样例丙",
          symbol: "CCC",
          quantity: "5",
          marketValue: "3",
          currency: "USD",
        },
      ],
    },
  ],
};

const ask = (content: string): ChatRequest => ({
  holdingsOnly: true,
  messages: [{ role: "user", content }],
});

test("the selected DeepSeek model sees only a read-only holdings tool and anonymous, currency-specific evidence", async (t) => {
  const requests: string[] = [];
  const conversation = createDeepSeekChat(
    { apiKey: "fixture", model: "selected-fixture" },
    (_url, init) => {
      const body = String(init?.body);
      requests.push(body);
      const view = ["summary", "positions"].at(requests.length - 1);
      const message = view
        ? {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: `fixture-${view}`,
                type: "function",
                function: {
                  name: "read_holdings",
                  arguments: JSON.stringify({ view }),
                },
              },
            ],
          }
        : { role: "assistant", content: "样例甲的人民币持仓占比为 15%。" };
      return Promise.resolve(
        Response.json({
          id: "mock",
          object: "chat.completion",
          created: 1,
          model: "selected-fixture",
          choices: [
            { index: 0, finish_reason: view ? "tool_calls" : "stop", message },
          ],
        })
      );
    }
  );
  t.after(() => conversation.close());
  const reply = await answerFromSnapshot(
    ask("private-name 的市值与明细，编号 private-id"),
    new AbortController().signal,
    conversation,
    snapshot
  );
  assert.equal(reply.text, "样例甲的人民币持仓占比为 15%。");
  assert.equal(requests.length, 3);
  for (const text of requests) {
    const data = JSON.parse(text);
    assert.equal(data.model, "selected-fixture");
    assert.equal(data.tools.length, 1);
    assert.equal(data.tools[0].function.name, "read_holdings");
    assert.ok(!text.includes("private-"));
    assert.ok(!text.includes("read_review_queue"));
  }
  assert.ok(requests[0]?.includes("账户 1"));
  assert.ok(!requests[0]?.includes("样例甲"));
  const evidence = requests.at(-1)?.replaceAll('\\"', '"');
  assert.ok(evidence?.includes("2026-10-22"));
  assert.ok(evidence?.includes('"currency":"CNY","marketValue":"200"'));
  assert.ok(evidence?.includes('"currency":"USD","marketValue":"3"'));
  assert.ok(evidence?.includes('"weightPercent":"15.00"'));
  assert.ok(evidence?.includes('"weightPercent":"85.00"'));
});

test("CSV, absent snapshots and unavailable transaction history never reach a model", async () => {
  let calls = 0;
  const conversation = {
    replyToHoldings: () => {
      calls += 1;
      return Promise.resolve({ text: "unverified" });
    },
  };
  const { signal } = new AbortController();
  const responses = await Promise.all(
    [
      { ...snapshot, source: "csv" as const },
      { ...snapshot, importedAt: null },
      { ...snapshot, accounts: [] },
    ].map((source) =>
      answerFromSnapshot(ask("我的持仓"), signal, conversation, source)
    )
  );
  assert.ok(responses.every(({ text }) => text.includes("同花顺")));
  const gain = await answerFromSnapshot(
    ask("最近一笔成交赚了多少"),
    signal,
    conversation,
    snapshot
  );
  assert.ok(gain.text.includes("缺少历史成交"));
  assert.equal(calls, 0);
  const ungrounded = await answerFromSnapshot(
    ask("持仓明细"),
    signal,
    conversation,
    snapshot
  );
  assert.ok(!ungrounded.text.includes("unverified"));
  assert.equal(calls, 1);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    answerFromSnapshot(
      ask("持仓明细"),
      controller.signal,
      conversation,
      snapshot
    ),
    { name: "AbortError" }
  );
  assert.equal(calls, 1);
});
