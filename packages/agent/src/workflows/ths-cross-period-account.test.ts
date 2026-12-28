import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type ChatResponse,
  chatRequestSchema,
  chatResponseSchema,
  type StoredThsMonth,
  thsMonthSchema,
} from "@milo/contracts";
import { localReview } from "./local-review.js";

const today = "2026-12-27";
const symbol = "000101";
const never = () => assert.fail("unexpected non-monthly dependency");
const privateData = /private-|同名账户/u;
const wrongEvidence = /1200|青山工业|000101|核对一致/u;

function month(
  through: string,
  ...balances: [string, number][]
): StoredThsMonth {
  const accounts = balances.map(([id, amount]) => {
    const profit = String(amount);
    const items = [
      { symbol, name: "青山工业", market: "SZ", type: "stock", profit },
    ];
    return {
      externalId: `manual_id:private-${id}`,
      name: "同名账户",
      kind: "stock",
      currency: "CNY",
      sourceAsOf: null,
      cash: {
        startAsset: "1000",
        endAsset: String(1000 + amount),
        moneyIn: null,
        moneyOut: null,
        bonus: null,
        profit,
      },
      cleared: [],
      transactions: [
        {
          date: through,
          operation: "买入",
          name: "青山工业",
          symbol,
          quantity: profit,
          price: "1",
          amount: `-${profit}`,
          fee: "0",
          cost: null,
          note: null,
        },
      ],
      openingNav: {
        date: new Date(
          Date.UTC(
            Number(through.slice(0, 4)),
            Number(through.slice(5, 7)) - 1,
            0
          )
        )
          .toISOString()
          .slice(0, 10),
        netValue: "1",
      },
      profit,
      daily: [
        {
          date: through,
          profit,
          asset: null,
          netAsset: null,
          netValue: String(1 + amount / 100),
        },
      ],
      attribution: {
        total: profit,
        items,
        days: [{ date: through, profit, items }],
      },
    };
  });
  return {
    ...thsMonthSchema.parse({ month: through.slice(0, 7), through, accounts }),
    importedAt: `${through}T00:00:00.000Z`,
    revision: randomUUID(),
  };
}

// A is account 2 in the combined directory. Last year account 2 was B,
// with the same display name, currency and security as A.
const anchor = month(today, ["C", 500]);
const recent = [
  month("2026-09-30", ["A", 10], ["B", 1]),
  month("2026-10-31", ["A", 20], ["B", 2]),
  month("2026-11-30", ["A", 30], ["B", 3]),
  anchor,
];
const annual = Array.from({ length: 12 }, (_, i) => {
  const through = new Date(Date.UTC(2025, i + 1, 0)).toISOString().slice(0, 10);
  return month(through, ["B", 100], ["A", 2]);
});
const history = [...annual, ...recent];

async function ask(
  content: string,
  prior?: ChatResponse,
  months = history,
  historyRange = async (first: string, last: string) =>
    months.filter((m) => m.month >= first && m.month <= last)
) {
  const req = chatRequestSchema.parse({
    local: true,
    historyMonth: anchor.month,
    review: prior?.review,
    messages: [{ role: "user", content }],
  });
  const result = chatResponseSchema.parse(
    await localReview(
      req,
      {
        history: async (key) => months.find((m) => m.month === key) ?? null,
        historyRange,
        journal: never,
        snapshots: never,
        plan: never,
      },
      new AbortController().signal,
      today
    )
  );
  assert.doesNotMatch(JSON.stringify(result), privateData);
  return result;
}

function amounts(answer: ChatResponse) {
  return answer.charts?.flatMap((chart) =>
    chart.items.map((item) => item.amount)
  );
}

function rejected(answer: ChatResponse) {
  assert.equal(answer.charts, undefined, answer.text);
  assert.doesNotMatch(answer.text, wrongEvidence);
  assert.ok(answer.review?.kind !== "ths" || !answer.review.period);
}

for (const [kind, query, ref] of [
  ["trend", "最近三个完整月的收益趋势", "R1"],
  ["comparison", "10月和11月的收益归因", "B1"],
] as const) {
  async function focus() {
    const result = await ask(ref, await ask(query));
    assert.ok(
      result.review?.kind === "ths" && result.review[kind],
      result.text
    );
    assert.equal(result.review.account, 2);
    assert.equal(result.review.symbol, symbol);
    assert.deepEqual(amounts(result), ["30"]);
    return result;
  }

  test(`${kind}: an annual follow-up remaps the historical account by identity`, async () => {
    const answer = await ask("去年呢", await focus());
    assert.ok(
      answer.review?.kind === "ths" && answer.review.period,
      answer.text
    );
    assert.deepEqual(amounts(answer), ["24"], answer.text);
    assert.equal(answer.review.account, 3);
    assert.equal(answer.review.symbol, symbol);
    assert.equal(answer.charts?.[0]?.currency, "账户 3 · CNY");
    assert.deepEqual(
      answer.review.period.versions,
      annual.map((m) => m.revision)
    );
    assert.ok(!answer.text.includes("1200"));
  });

  test(`${kind}: an absent historical account cannot become a namesake`, async () => {
    const missing = annual.map((m) => month(m.through, ["B", 100]));
    const answer = await ask("去年这个账户呢", await focus(), [
      ...missing,
      ...recent,
    ]);
    rejected(answer);
    assert.ok(answer.text.includes("账户"), answer.text);
  });

  test(`${kind}: an explicit ordinal that now points to a different account is refused`, async () => {
    const answer = await ask("去年账户2的收益归因", await ask(query));
    rejected(answer);
    assert.ok(answer.text.includes("序号"), answer.text);
  });

  test(`${kind}: changes to the original directory revisions invalidate a follow-up`, async () => {
    const changed = history.map((m) =>
      m.month === "2026-10" ? { ...m, revision: randomUUID() } : m
    );
    const answer = await ask("去年呢", await focus(), changed);
    rejected(answer);
    assert.ok(answer.text.includes("已更新"), answer.text);
  });

  test(`${kind}: an independent annual request for all accounts clears the previous focus`, async () => {
    const answer = await ask("去年所有账户的收益归因", await focus());
    assert.ok(
      answer.review?.kind === "ths" && answer.review.period,
      answer.text
    );
    assert.equal(answer.review.account, undefined);
    assert.equal(answer.review.symbol, undefined);
    assert.deepEqual(amounts(answer), ["1200", "24"], answer.text);
  });
  test(`${kind}: cash, curves, calendars, trades and positions reject reassigned numbers`, async () => {
    const prior = await ask(query);
    const answers = await Promise.all(
      [
        "去年账户2的资产变动",
        "去年账户2的收益曲线",
        "2025年11月账户2的盈亏日历",
        "去年账户2的交易流水",
        "去年账户2的仓位变化",
      ].map((q) => ask(q, prior))
    );
    for (const answer of answers) {
      rejected(answer);
      assert.ok(answer.text.includes("序号发生变化"), answer.text);
    }
  });

  test(`${kind}: account references retain the correct book without restricting to one security`, async () => {
    const prior = await focus();
    const answers = await Promise.all(
      [
        "去年这个账户的资产变动",
        "去年这个账户的收益曲线",
        "2025年11月这个账户的盈亏日历",
        "去年这个账户的交易流水",
      ].map((q) => ask(q, prior))
    );
    for (const answer of answers) {
      assert.ok(answer.review?.kind === "ths", answer.text);
      assert.equal(answer.review.account, 3, answer.text);
      assert.equal(answer.review.symbol, undefined);
      assert.ok(!answer.text.includes("账户 2"), answer.text);
    }
    assert.ok(answers[0]?.text.includes("+24.00"), answers[0]?.text);
    assert.equal(answers[1]?.curves?.[0]?.account, 3);
    assert.equal(answers[2]?.calendars?.[0]?.account, 3);
    // The timeline preserves the source month index, while the report uses the union's account 3.
    assert.equal(answers[3]?.timeline?.items[0]?.account, 2);
    assert.equal(answers[3]?.timeline?.items[0]?.quantity, "2");
  });

  test(`${kind}: a security reference follows the same market on a different account number`, async () => {
    const prior = await focus();
    const trades = await ask("去年这只的交易流水", prior);
    assert.ok(trades.review?.kind === "ths", trades.text);
    assert.equal(trades.review.account, 3);
    assert.equal(trades.review.symbol, symbol);
    assert.ok(trades.text.includes("账户 3"), trades.text);
    const other = structuredClone(history);
    for (const m of other.slice(0, 12)) {
      const book = m.accounts[1]?.attribution;
      const daily = book?.days[0]?.items?.[0];
      const item = book?.items[0];
      assert.ok(daily && item);
      daily.market = "SH";
      item.market = "SH";
    }
    const changed = await Promise.all(
      ["去年呢", "去年这只的交易流水", "去年这只的仓位变化"].map((q) =>
        ask(q, prior, other)
      )
    );
    for (const reply of changed) {
      rejected(reply);
      assert.ok(reply.text.includes("不同市场"), reply.text);
    }
  });

  test(`${kind}: resetting to all accounts does not depend on the old reports`, async () => {
    const answer = await ask("去年所有账户的收益归因", await focus(), [
      ...annual,
      anchor,
    ]);
    assert.deepEqual(amounts(answer), ["1200", "24"], answer.text);
  });
}

test("a gap month cannot introduce an account or invalidate the previous directory", async () => {
  const september = month("2026-09-30", ["C", 10]);
  const november = month("2026-11-30", ["A", 30], ["B", 3]);
  const data = [september, month("2026-10-31", ["B", 777]), november, anchor];
  const previous = await ask("9月和11月账户2的收益归因", undefined, data);
  const answer = await ask("去年呢", previous, [
    ...annual,
    september,
    month("2026-10-31", ["B", 99]),
    november,
    anchor,
  ]);
  assert.deepEqual(amounts(answer), ["24"], answer.text);
  assert.ok(answer.review?.kind === "ths" && answer.review.account === 3);
  const missing = await ask(
    "去年呢",
    await ask("9月和11月账户1的收益归因", undefined, data),
    [...annual, ...data]
  );
  rejected(missing);
  assert.ok(missing.text.includes("没有原账户"), missing.text);
});

test("overlapping periods cannot combine different revisions of the same month", async () => {
  const prior = await ask("B1", await ask("10月和11月的收益归因"));
  const fresh = month("2026-11-30", ["B", 900], ["A", 30]);
  const answer = await ask("11月呢", prior, history, (first, last) => {
    if (first === fresh.month && last === fresh.month) {
      return Promise.resolve([fresh]);
    }
    return Promise.resolve(
      history.filter((m) => m.month >= first && m.month <= last)
    );
  });
  rejected(answer);
  assert.ok(answer.text.includes("已更新"), answer.text);
});

test("calendar and curve follow-ups resolve historical account numbers in both directions", async () => {
  await Promise.all(
    ["盈亏日历", "收益曲线"].map(async (view) => {
      const first = await ask(`2025年11月账户3的${view}`);
      assert.ok(
        first.review?.kind === "ths" && first.review.account === 3,
        first.text
      );
      const answers = await Promise.all(
        ["收益归因", "资产变动", "收益曲线", "盈亏日历", "交易流水"].map(
          (topic) => ask(`11月这个账户的${topic}`, first)
        )
      );
      for (const answer of answers) {
        assert.ok(
          answer.review?.kind === "ths" && answer.review.account === 2,
          answer.text
        );
        assert.ok(!answer.text.includes("账户 3"), answer.text);
      }
      const [attribution] = answers;
      assert.ok(attribution);
      assert.deepEqual(amounts(attribution), ["30"]);
    })
  );
});
