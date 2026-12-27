import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type ChatResponse,
  chatRequestSchema,
  chatResponseSchema,
  reviewScopeSchema,
  thsMonthSchema,
} from "@milo/contracts";
import { localReview } from "./local-review.js";

const today = "2026-12-15";
const query = "最近三个月，哪些股票持续拖累我的收益，哪些股票正在改善？";
const never = () => assert.fail("Unexpected external data or planner");
const hidden = /private|其它机主|998877/u;
const sample = [
  [-12, -10, -7],
  [-9, -10, -11],
  [-5, 0, 12],
  [4, 2, 8],
  [9, null, 27],
  [1, 0, 1],
];
function month(i: number, profits = sample) {
  const ym = `2026-${10 + i}`;
  const date = `${ym}-02`;
  const items = profits.flatMap((values, k) => {
    const p = values[i];
    if (typeof p !== "number") {
      return [];
    }
    return [
      {
        name: k === 1 ? "明月实业" : `示例${k}`,
        symbol: String(100_101 + k),
        market: "SZ",
        type: "stock",
        profit: String(p),
      },
    ];
  });
  const profit = String(items.reduce((n, row) => n + Number(row.profit), 0));
  const book = {
    name: "其它机主",
    externalId: "private-book",
    currency: "CNY",
    kind: "stock",
    profit,
    cash: null,
    cleared: [],
    sourceAsOf: null,
    transactions: [
      {
        date,
        name: "示例0",
        symbol: "100101",
        operation: "买入",
        price: "10",
        quantity: "20",
        fee: "1",
        cost: "998877",
        amount: "-201",
        note: "private-book",
      },
    ],
    daily: [{ date, profit, asset: null, netValue: null, netAsset: null }],
    attribution: { total: profit, items, days: [{ date, items, profit }] },
  };
  return {
    ...thsMonthSchema.parse({
      month: ym,
      through: [`${ym}-31`, `${ym}-30`, today][i],
      accounts: [book],
    }),
    revision: randomUUID(),
    importedAt: `${today}T10:00:00.000Z`,
  };
}
const history = [month(0), month(1), month(2)];
async function ask(q: string, prior?: ChatResponse, months = history) {
  const request = chatRequestSchema.parse({
    local: true,
    historyMonth: "2026-12",
    review: prior?.review,
    messages: [{ role: "user", content: q }],
  });
  const result = chatResponseSchema.parse(
    await localReview(
      request,
      {
        history: async () => months.at(-1) ?? null,
        historyRange: async (a, b) =>
          months.filter((m) => a <= m.month && m.month <= b),
        positionSnapshots: async () => [],
        journal: never,
        snapshots: never,
        plan: never,
      },
      new AbortController().signal,
      today
    )
  );
  assert.doesNotMatch(JSON.stringify(result), hidden);
  return result;
}
function labels(result: ChatResponse) {
  return result.charts
    ?.flatMap((chart) => chart.items.map((item) => item.label.split(" · ")[2]))
    .sort();
}
test("the requested combined question returns an inclusive union with per-security explanations and honest gaps", async () => {
  const result = await ask(query);
  assert.deepEqual(labels(result), ["100101", "100102", "100103"], result.text);
  assert.ok(
    result.text.includes("持续拖累、逐期改善") &&
      result.text.includes("持续拖累、逐期下降")
  );
  assert.ok(result.text.includes("1 项金额不全"));
  const row = result.charts?.[0]?.items.find((r) => r.label.includes("100101"));
  assert.deepEqual(row?.series, ["-12", "-10", "-7"]);
  assert.equal(row?.amount, "-7");
  const negative = await ask("只看持续拖累的", result);
  assert.deepEqual(labels(negative), ["100101", "100102"]);
  const both = await ask("只看持续拖累且逐月改善的股票", negative);
  assert.deepEqual(labels(both), ["100101"], both.text);
  const up = await ask("哪些股票在逐期改善？", both);
  assert.deepEqual(labels(up), ["100101", "100103"]);
  const all = await ask("全部股票", up);
  assert.deepEqual(labels(all), [
    "100101",
    "100102",
    "100103",
    "100104",
    "100106",
  ]);
  assert.ok(
    all.text.includes("100105") && all.text.includes("+9 → 未提供 → +27")
  );
});
test("an attribution-only name stays intact when comparing three months or filtering the trend", async () => {
  const list = await ask(query);
  const focus = await Promise.all([
    ask("最近三个月明月实业的收益"),
    ask("10月、11月和12月明月实业的收益"),
    ask("只看明月实业", list),
  ]);
  for (const reply of focus) {
    assert.deepEqual(labels(reply), ["100102"], reply.text);
    assert.deepEqual(reply.charts?.[0]?.items[0]?.series, ["-9", "-10", "-11"]);
  }
});
test("R selection keeps the indexed month and security for contribution, positions or a local trade and note", async () => {
  const list = await ask("近3个月持续拖累且正在改善的股票");
  const selection = await ask("R1", list);
  assert.deepEqual(labels(selection), ["100101"], selection.text);
  const rows = await ask("R1 第2期的交易流水", list);
  assert.ok(rows.review?.kind === "ths" && rows.review.windowRows, rows.text);
  assert.equal(rows.review.period?.start, "2026-11-01");
  assert.equal(rows.review.symbol, "100101");
  const detail = await ask("L1 备注呢", rows);
  assert.ok(
    detail.text.includes("原月报 2026-11") &&
      detail.text.includes("含敏感信息，已隐藏"),
    detail.text
  );
  const first = await ask("第一期的盈亏", selection);
  assert.ok(
    first.review?.kind === "ths" && first.review.period?.start === "2026-10-01",
    first.text
  );
  assert.equal(first.review.symbol, "100101");
  assert.equal(first.charts?.[0]?.items.length, 1);
  const last = await ask("末期的仓位变化", selection);
  assert.ok(
    last.review?.kind === "ths" && last.review.period?.start === "2026-12-01",
    last.text
  );
  assert.equal(last.review.symbol, "100101");
  assert.equal(last.review.view, "positions");
});
test("trend review and chart contracts reject mismatched, overlapping or mixed-period data", async () => {
  const result = await ask(query);
  const { review } = result;
  assert.ok(review?.kind === "ths" && review.trend, result.text);
  const { periods } = review.trend;
  assert.equal(
    reviewScopeSchema.safeParse({
      ...review,
      trend: { ...review.trend, periods: [...periods].reverse() },
    }).success,
    false
  );
  assert.equal(
    reviewScopeSchema.safeParse({ ...review, period: periods[0] }).success,
    false
  );
  const chart = result.charts?.[0];
  const row = chart?.items[0];
  assert.ok(chart && row);
  for (const item of [
    { ...row, amount: "100" },
    { ...row, series: ["1", "2"] },
    { ...row, previous: "0" },
  ]) {
    assert.equal(
      chatResponseSchema.safeParse({
        ...result,
        charts: [{ ...chart, items: [item] }],
      }).success,
      false
    );
  }
});

test("a shrinking loss improves earnings, while growing losses reduce earnings", async () => {
  const improving = await ask("最近三个月，哪些股票亏损在减少？");
  assert.deepEqual(labels(improving), ["100101"], improving.text);
  for (const result of await Promise.all([
    ask("哪些股票的亏损越来越少？", improving),
    ask("只看亏损逐月收窄的", improving),
    ask("最近三个月每月收益为负且正在改善的股票"),
  ])) {
    assert.deepEqual(labels(result), ["100101"], result.text);
  }
  const decline = await ask("最近三个月哪些股票亏损在扩大？");
  assert.deepEqual(labels(decline), ["100102"], decline.text);
  const up = await ask("近三个月股票盈亏逐期改善");
  assert.deepEqual(labels(up), ["100101", "100103"], up.text);
  const worse = await ask("哪些股票的亏损逐月上升？", up);
  assert.deepEqual(labels(worse), ["100102"], worse.text);
  const all = await ask("近三个月按月对比一下股票的盈亏变化");
  assert.equal(labels(all)?.length, 5, all.text);
  const positive = await ask("只看每月收益为正的股票", all);
  assert.deepEqual(labels(positive), ["100104"], positive.text);
});

test("each signed trend is evaluated separately in a combined request", async () => {
  const values = [...sample, [2, 3, 4], [4, 3, 2]];
  const months = [0, 1, 2].map((index) => month(index, values));
  const answer = await ask(
    "最近三个月，哪些股票亏损在减少，哪些股票盈利在增加？",
    undefined,
    months
  );
  assert.deepEqual(labels(answer), ["100101", "100107"], answer.text);
  assert.ok(answer.text.includes("亏损逐期减少或盈利逐期增加"));
  const down = await ask("只看亏损扩大或盈利减少的股票", answer, months);
  assert.deepEqual(labels(down), ["100102", "100108"], down.text);
  const both = await ask("亏损在减少和持续盈利的股票", down, months);
  assert.deepEqual(labels(both), ["100101", "100104", "100107", "100108"]);
});
