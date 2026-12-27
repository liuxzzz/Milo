import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type ChatResponse,
  chatRequestSchema,
  chatResponseSchema,
  thsMonthSchema,
} from "@milo/contracts";
import { localReview } from "./local-review.js";
import { tradeFollowUp } from "./ths-trade-detail.js";

const through = "2026-12-16";
const instrument = { symbol: "000101", name: "合成证券" };
function trade(date: string, units: number, price: number) {
  return {
    ...instrument,
    date,
    operation: units > 0 ? "买入" : "卖出",
    quantity: String(Math.abs(units)),
    price: String(price),
    amount: String(-units * price - 1),
    cost: null,
    fee: "1",
    note: null,
  };
}

const data = {
  ...thsMonthSchema.parse({
    month: "2026-12",
    through,
    accounts: [
      {
        externalId: "manual_id:synthetic",
        name: "示例账户",
        kind: "stock",
        currency: "CNY",
        cash: null,
        sourceAsOf: null,
        // The monthly account lost money despite both profitable sales.
        profit: "-4321.90",
        daily: [],
        transactions: [
          trade("2026-12-01", 200, 10),
          trade("2026-12-02", -100, 11),
          trade("2026-12-03", -100, 12),
        ],
        cleared: [
          {
            ...instrument,
            openDate: "2026-12-01",
            closeDate: "2026-12-03",
            cycleCount: 1,
            buyPrice: "10",
            sellPrice: "11.5",
            fee: "3",
            profit: "297",
            note: null,
          },
        ],
      },
    ],
  }),
  importedAt: `${through}T08:00:00.000Z`,
  revision: randomUUID(),
};

async function ask(content: string, previous?: ChatResponse, source = data) {
  const request = chatRequestSchema.parse({
    local: true,
    historyMonth: source.month,
    review: previous?.review,
    messages: [{ role: "user", content }],
  });
  const never = () => assert.fail("unexpected unrelated data request");
  return chatResponseSchema.parse(
    await localReview(
      request,
      {
        history: async () => source,
        historyRange: async () => [source],
        journal: never,
        snapshots: never,
        plan: never,
      },
      new AbortController().signal,
      through
    )
  );
}

const prompts = [
  ["所选月交易流水", "#1-3"],
  ["12月1日到12月3日的交易流水", "L1"],
  ["12月1日和12月3日的交易流水", "L1"],
] as const;
const questions = [
  "赚了多少",
  "盈利多少",
  "净赚多少",
  "我赚了多少",
  "是赚是亏",
  "这笔盈利多少",
  "亏损多少",
  "亏了多少钱",
  "已实现盈亏",
  "卖出净额",
  "这笔卖出的净盈亏",
  "分摊成本",
  "费用和成本",
  "成本呢",
  "还剩多少股？",
];

for (const [prompt, ref] of prompts) {
  test(`${prompt} keeps short questions on the selected sale, then on the chosen T step`, async () => {
    const list = await ask(prompt);
    const selected = await ask(ref, list);
    assert.equal(selected.timeline?.selected, ref, selected.text);
    const result = await ask(`${ref} 这笔卖出赚了多少`, selected);
    const earlier = await ask("T2 已实现盈亏", result);
    await Promise.all(
      questions.map(async (question) => {
        const last = await ask(question, selected);
        assert.equal(last.timeline?.selected, "T3", question + last.text);
        assert.equal(last.timeline.items[2]?.realized, "198.50");
        assert.ok(last.text.includes("已实现盈亏 198.50"), last.text);
        assert.ok(!last.text.includes("-4321.90"), last.text);
        const step = await ask(question, earlier);
        assert.equal(step.timeline?.selected, "T2", question + step.text);
        assert.equal(step.timeline.items[1]?.realized, "98.50");
        assert.equal(step.timeline.items[1]?.after, "100");
        assert.ok(step.text.includes("已实现盈亏 98.50"), step.text);
        assert.ok(!step.text.includes("-4321.90"), step.text);
      })
    );
    const purchase = await ask("T1", result);
    assert.equal(purchase.timeline?.selected, "T1");
    const rejected = await ask("卖出净额", purchase);
    assert.ok(
      rejected.text.includes("买卖方向") && !rejected.timeline,
      rejected.text
    );
    assert.deepEqual(rejected.review, purchase.review);
    const page = await ask("返回时间线", earlier);
    assert.equal(page.timeline?.kind, "cycle");
    assert.equal(page.timeline.selected, undefined);
    assert.ok(page.review?.kind === "ths");
    assert.equal(tradeFollowUp("成本呢", page.review), "成本呢");
    const stale = await ask("分摊成本", selected, {
      ...data,
      revision: randomUUID(),
    });
    assert.ok(stale.text.includes("已更新") && !stale.timeline);
  });

  test(`${prompt} leaves new dates, filters and conflicting references outside the sale`, async () => {
    const list = await ask(prompt);
    assert.ok(list.review?.kind === "ths");
    assert.equal(tradeFollowUp("赚了多少", list.review), "赚了多少");
    const selected = await ask(ref, list);
    const replay = await ask("分摊成本", selected);
    await Promise.all(
      [selected, replay].map(async (previous) => {
        const { review } = previous;
        assert.ok(review?.kind === "ths");
        const changes = [
          "12月2日赚了多少",
          "12月2日我赚了多少",
          "12月1日和12月2日的盈亏比较",
          "账户2的成本呢",
          "未知证券成本呢",
          "123456赚了多少",
          "L1 和 L2 赚了多少",
          "T2 和 T3 已实现盈亏",
        ];
        await Promise.all(
          changes.map(async (question) => {
            assert.equal(tradeFollowUp(question, review), question);
            const fresh = await ask(question, previous);
            assert.ok(!fresh.timeline, question + fresh.text);
            assert.ok(!fresh.text.includes("198.50"), fresh.text);
          })
        );
      })
    );
  });
}

test("an explicit account question still returns the monthly loss after selecting a profitable sale", async () => {
  const detail = await ask("#1-3", await ask("所选月交易流水"));
  const sale = await ask("盈利多少", detail);
  assert.ok(sale.text.includes("已实现盈亏 198.50"), sale.text);
  const summary = await ask("各账户盈亏", sale);
  assert.ok(
    summary.review?.kind === "ths" && summary.review.view === "summary"
  );
  assert.ok(
    summary.text.includes("-4321.90") && !summary.timeline,
    summary.text
  );
  assert.ok(!summary.text.includes("198.50"), summary.text);
});
