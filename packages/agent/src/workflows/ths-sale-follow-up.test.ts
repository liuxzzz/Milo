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

for (const [prompt, ref] of prompts) {
  test(`${prompt} values only the selected sale at an explicit same-unit mark`, async () => {
    const list = await ask(prompt);
    const sale = await ask(ref, list);
    const hint = await ask("如果当时没卖呢？", sale);
    assert.ok(hint.text.includes("估值日和假设单价"), hint.text);
    assert.equal(hint.timeline?.selected, ref);
    const priced = await ask(
      `假如当时没卖 ${ref}，估值日 2026-12-16，按原币单价 13.5`,
      hint
    );
    assert.equal(priced.timeline?.selected, ref, priced.text);
    assert.ok(priced.text.includes("假设市值 1350.00"), priced.text);
    assert.ok(priced.text.includes("卖出净额 1199.00"), priced.text);
    assert.ok(priced.text.includes("多 151.00 CNY"), priced.text);
    const revised = await ask("那 11 呢？", priced);
    assert.ok(revised.text.includes("少 99.00 CNY"), revised.text);
    assert.ok(revised.text.includes("2026-12-16"), revised.text);
    const back = await ask("返回时间线", revised);
    assert.deepEqual(back.timeline, list.timeline);
    const replay = await ask("分摊成本", sale);
    const step = await ask("T2", replay);
    const earlier = await ask("如果没卖，2026-12-03 按 11.10 元", step);
    assert.equal(earlier.timeline?.selected, "T2", earlier.text);
    assert.ok(earlier.text.includes("多 11.00 CNY"), earlier.text);
    assert.ok(earlier.text.includes("卖出净额 1099.00"), earlier.text);
    const stale = await ask("那 10 呢", priced, {
      ...data,
      revision: randomUUID(),
    });
    assert.ok(stale.text.includes("已更新"), stale.text);
    assert.ok(!stale.timeline);
  });
}

test("a named missed sale starts a scoped timeline and never reuses a different fill", async () => {
  const named = await ask("如果我当时没有卖掉合成证券，现在能多赚多少钱？");
  assert.equal(named.timeline?.count, 3, named.text);
  assert.equal(named.timeline?.selected, undefined);
  assert.ok(
    named.review?.kind === "ths" && named.review.symbol === instrument.symbol
  );
  const direct = await ask("最近一笔卖出");
  assert.equal(direct.timeline?.selected, "#1-3", direct.text);
  const priced = await ask("如果没卖，2026-12-05 按 11.99 元", direct);
  assert.ok(priced.text.includes("与卖出净额相同"), priced.text);
  await Promise.all(
    [
      "如果当时没卖另一家公司呢",
      "账户2如果没卖，2026-12-06 按 15 元",
      "假如当时没卖 #1-2，估值日 2026-12-16，按原币单价 14",
      "如果没卖，2026-12-01 按 15 元",
      "如果没卖，2026-02-30 按 15 元",
      "假如没卖，2026-12-15 按 15 USD",
      "如果没卖，2026-12-15 按 15 元和 16 元",
      "如果没卖，2026-12-15 按 0 元",
      "如果没卖，2026-12-15 按 1e10 元",
    ].map(async (q) => {
      const rejected = await ask(q, priced);
      assert.ok(!rejected.text.includes("假设市值"), q + rejected.text);
      assert.ok(!(rejected.review?.kind === "ths" && rejected.review.hold));
    })
  );
  const purchase = await ask("#1-1", priced);
  const denied = await ask("如果没卖，2026-12-05 按 11 元", purchase);
  assert.ok(denied.text.includes("只适用于股票账户的普通卖出"), denied.text);
  assert.ok(!denied.text.includes("假设市值"));
});

test("same-unit assumptions are explicit and conflicting statements block all timeline kinds", async () => {
  await Promise.all(
    prompts.flatMap(([prompt, ref]) =>
      [false, true].map(async (conflict) => {
        const source = {
          ...data,
          accounts: data.accounts.map((book) => ({
            ...book,
            ...(conflict ? { statementCurrency: "USD" } : { currency: null }),
          })),
        };
        const page = await ask(prompt, undefined, source);
        const detail = await ask(ref, page, source);
        const quote = await ask(
          `假如当时没卖 ${ref}，估值日 2026-12-16，按原币单价 14`,
          detail,
          source
        );
        if (conflict) {
          assert.ok(!quote.text.includes("假设市值"), quote.text);
          assert.ok(quote.text.includes("币种"), quote.text);
        } else {
          assert.ok(quote.text.includes("多 201.00 原币单位"), quote.text);
          assert.ok(quote.text.includes("未注明币种"));
          const mismatch = await ask("那 14 元呢", quote, source);
          assert.ok(!mismatch.text.includes("假设市值"));
        }
      })
    )
  );
});

test("a first hold question offers stock entries without choosing one or joining two prices", async () => {
  const list = await ask("我如果当时没卖呢");
  assert.equal(list.timeline?.selected, undefined);
  assert.equal(list.timeline?.count, 3);
  assert.ok(list.text.includes("同花顺投资账本"));
  const selected = await ask("#1-2", list);
  const hint = await ask("我如果当时没卖呢", selected);
  assert.equal(hint.timeline?.selected, "#1-2");
  const result = await ask("估值日 2026-12-16，假设单价 12", hint);
  assert.ok(result.text.includes("多 101.00 CNY"), result.text);
  const conflict = await ask("那 12 30 呢", result);
  assert.ok(!conflict.text.includes("假设市值"));
  const invalid = {
    ...result,
    review: {
      ...result.review,
      hold: { ref: "#1-2", account: 1, soldOn: "2026-12-01" },
    },
  };
  assert.equal(chatResponseSchema.safeParse(invalid).success, false);
});
