import assert from "node:assert/strict";
import test from "node:test";
import {
  type ChatResponse,
  chatRequestSchema,
  chatResponseSchema,
  thsMonthSchema,
} from "@milo/contracts";
import { localReview } from "./local-review.js";

const date = "2026-03-20";
const buy = {
  date,
  symbol: "000012",
  name: "示例股份",
  operation: "买入",
  quantity: "100",
  price: "10",
  amount: "1000",
  fee: "1",
  cost: null,
  note: "仅单笔可见",
};
const stock = {
  externalId: "manual_id:A",
  name: "模拟股票账户",
  kind: "stock",
  sourceAsOf: null,
  currency: "CNY",
  cash: null,
  daily: [],
  profit: null,
  transactions: [buy, buy, { ...buy, symbol: "000013", name: "远山股份" }],
  cleared: [],
};
const fund = {
  ...stock,
  externalId: "fund:F",
  name: "模拟基金账户",
  kind: "fund",
  cleared: null,
  transactions: [
    {
      ...buy,
      name: "演示基金",
      symbol: "000022",
      operation: "申购",
      fee: null,
      note: null,
    },
  ],
};
const data = {
  ...thsMonthSchema.parse({
    month: "2026-03",
    through: date,
    accounts: [stock, fund],
  }),
  revision: "04aeecf3-99ac-4da0-a737-a499bbe2fd58",
  importedAt: "2026-03-20T00:00:00.000Z",
};
const never = () => assert.fail("unexpected dependency");
async function ask(content: string, prior?: ChatResponse) {
  return chatResponseSchema.parse(
    await localReview(
      chatRequestSchema.parse({
        local: true,
        historyMonth: data.month,
        review: prior?.review,
        messages: [{ role: "user", content }],
      }),
      {
        history: () => Promise.resolve(data),
        journal: never,
        snapshots: never,
        plan: never,
      },
      new AbortController().signal,
      date
    )
  );
}

for (const [filter, ref] of [
  ["只看基金账户", "#2-1"],
  ["只看账户2", "#2-1"],
  ["只看远山股份", "#1-3"],
] as const) {
  test(`ordinal and date-based fee requests retain the monthly filter ${filter}`, async () => {
    const list = await ask(filter, await ask("交易流水"));
    assert.deepEqual(
      list.timeline?.items.map((r) => r.ref),
      [ref]
    );
    const questions = [
      "第一笔的手续费和备注",
      "最近一笔手续费",
      "最早一笔手续费",
    ];
    const details = await Promise.all(questions.map((q) => ask(q, list)));
    for (const detail of details) {
      assert.equal(detail.timeline?.selected, ref, detail.text);
      assert.ok(
        detail.text.includes(ref === "#2-1" ? "费用 未提供" : "费用 1")
      );
      assert.ok(
        detail.text.includes(ref === "#2-1" ? "备注　未提供" : "仅单笔可见")
      );
    }
  });
}

test("same-day clarification includes only the previously filtered security", async () => {
  const list = await ask("只看示例股份", await ask("交易流水"));
  const reply = await ask("第一笔的手续费和备注", list);
  assert.ok(reply.review?.kind === "ths");
  assert.deepEqual(reply.review.choices, ["#1-1", "#1-2"]);
  assert.ok(reply.text.includes("无法判断同日先后"));
  assert.ok(!reply.text.includes("仅单笔可见"));
});

test("an explicit account and security can replace a monthly asset filter", async () => {
  const list = await ask("只看基金账户", await ask("交易流水"));
  const detail = await ask("账户1的远山股份第一笔手续费", list);
  assert.ok(detail.review?.kind === "ths");
  assert.deepEqual(detail.review.choices, ["#1-3"]);
  assert.ok(detail.text.includes("仅单笔可见"));
});
