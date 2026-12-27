import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type ChatResponse,
  chatRequestSchema,
  chatResponseSchema,
  type LedgerAccountList,
  type StoredThsMonth,
  type ThsHistoryAccount,
  thsMonthSchema,
} from "@milo/contracts";
import { localReview } from "./local-review.js";

const today = "2026-12-16";
const identity = {
  externalId: "fund_key:private-01",
  name: "private-name",
  currency: "CNY",
};
const item = (n: number, profit: number) => ({
  name: ["青山制造", "红岩汽车", "西桥科技", "长风医药"][n] ?? `示例${n}`,
  symbol: String(100_001 + n),
  market: "SZ",
  type: "stock",
  profit: String(profit),
});
const row = {
  name: item(0, 0).name,
  symbol: item(0, 0).symbol,
  date: "2026-12-08",
  quantity: "100",
  price: "10",
  amount: "-1001",
  operation: "买入",
  fee: "1",
  cost: "888888",
  note: "private",
};
function sample(extra = 0): StoredThsMonth {
  const examples = Array.from({ length: extra }, (_, i) => item(i + 4, i + 1));
  const days = [
    {
      date: "2026-12-08",
      items: [item(0, 125), item(1, 10), item(2, -11), ...examples],
      profit: "124",
    },
    {
      date: "2026-12-10",
      items: [item(0, 10), item(1, 5), item(2, 5)],
      profit: "20",
    },
    {
      date: "2026-12-15",
      items: [
        item(0, -45),
        item(1, -22),
        item(2, 7),
        item(3, 60),
        ...examples.map((r) => ({ ...r, profit: "-1" })),
      ],
      profit: "0",
    },
  ];
  const account: ThsHistoryAccount = {
    ...identity,
    kind: "stock",
    cleared: [],
    profit: "144",
    transactions: [row],
    sourceAsOf: null,
    cash: null,
    daily: days.map(({ date, profit }) => ({
      date,
      profit,
      netAsset: null,
      asset: null,
      netValue: null,
    })),
    attribution: { total: "144", days, items: [item(0, 99_999)] },
  };
  return {
    ...thsMonthSchema.parse({
      month: "2026-12",
      through: today,
      accounts: [account],
    }),
    importedAt: "2026-12-16T08:00:00.000Z",
    revision: randomUUID(),
  };
}
const dec = sample();
function snapshot(): LedgerAccountList {
  return {
    source: "ths",
    importedAt: "2026-12-16T08:00:00.000Z",
    accounts: [
      {
        ...identity,
        holdingsImported: true,
        sourceAsOf: null,
        holdings: [
          {
            name: row.name,
            symbol: row.symbol,
            quantity: "345",
            costPrice: "12.1",
            currency: "CNY",
            marketValue: "4200",
          },
        ],
      },
    ],
  };
}
const never = () =>
  assert.fail("comparison crossed ledger, model or CSV boundary");
const hidden = /private|888888|99999|fund_key/u;
async function ask(
  q: string,
  prior?: ChatResponse,
  data = dec,
  positionSnapshots: () => Promise<LedgerAccountList[]> = never
) {
  const request = chatRequestSchema.parse({
    local: true,
    historyMonth: data.month,
    review: prior?.review,
    messages: [{ role: "user", content: q }],
  });
  const answer = chatResponseSchema.parse(
    await localReview(
      request,
      {
        history: () => Promise.resolve(data),
        historyRange: never,
        snapshots: never,
        plan: never,
        journal: never,
        positionSnapshots,
      },
      new AbortController().signal,
      today
    )
  );
  assert.doesNotMatch(JSON.stringify(answer), hidden);
  return answer;
}
const movement = "这周和上周比，哪些股票从赚钱变成亏钱？";
function comparison(reply: ChatResponse) {
  assert.ok(
    reply.review?.kind === "ths" && reply.review.comparison,
    reply.text
  );
  return reply.review.comparison;
}
function values(reply: ChatResponse) {
  return reply.charts?.flatMap((c) =>
    c.items.map((i) => [i.previous, i.amount])
  );
}
test("flip directions, select a stock and reopen both time windows for independent local trade checks", async () => {
  const flips = await ask(movement);
  assert.equal(comparison(flips).filter, "gainToLoss");
  assert.deepEqual(values(flips), [
    ["135", "-45"],
    ["15", "-22"],
  ]);
  assert.ok(
    flips.text.includes("变化 -180") && flips.text.includes("缺少可比金额"),
    flips.text
  );
  const more = await ask("这只股票同期有没有加仓？", flips);
  assert.ok(more.text.includes("编号") && !more.charts, more.text);
  const selected = await ask("B1", flips);
  assert.deepEqual(values(selected), [["135", "-45"]]);
  const positions = await ask("这只股票同期有没有加仓？", selected, dec, () =>
    Promise.resolve([snapshot()])
  );
  assert.ok(
    positions.text.includes("2026-12-07 至 2026-12-13") &&
      positions.text.includes("2026-12-14 至 2026-12-16"),
    positions.text
  );
  assert.ok(
    positions.text.includes("净买入 100") &&
      positions.text.includes("区间未查到买卖流水") &&
      positions.text.includes("无法确认区间加减仓")
  );
  assert.equal(comparison(positions).snapshotAt, snapshot().importedAt);
  const again = await ask("这只股票的盈亏呢", positions);
  assert.deepEqual(values(again), values(selected));
  assert.equal(comparison(again).snapshotAt, undefined);
  const next = await ask("那扭亏的呢？", flips);
  assert.deepEqual(values(next), [["-6", "7"]]);
  assert.equal(comparison(next).filter, "lossToGain");
  const shortcut = await ask("B1 同期有没有加仓？", flips, dec, () =>
    Promise.resolve([])
  );
  assert.ok(shortcut.text.includes("净买入 100"));
  const expired = await ask("还剩多少股", positions, dec, () =>
    Promise.resolve([])
  );
  assert.ok(!expired.review && expired.text.includes("快照已更新"));
});
test("a missing side stays unknown, reported zero is distinct and a date follow-up can open or leave comparison", async () => {
  const base = await ask("这周青山制造的收益");
  const versus = await ask("和上周比呢", base);
  assert.deepEqual(values(versus), [["135", "-45"]]);
  const all = await ask("全部股票盈亏", versus);
  assert.deepEqual(values(all), [
    ["135", "-45"],
    ["15", "-22"],
    ["-6", "7"],
  ]);
  assert.ok(
    all.text.includes("未提供 → +60") &&
      all.text.includes("+144 → 0") &&
      !all.text.includes("0 → +60"),
    all.text
  );
  assert.deepEqual(values(await ask("改善最多的呢", all)), [["-6", "7"]]);
  assert.deepEqual(values(await ask("下降最多的呢", all)), [
    ["135", "-45"],
    ["15", "-22"],
  ]);
  const week = await ask("上周收益归因", all);
  assert.ok(
    week.review?.kind === "ths" &&
      week.review.period?.start === "2026-12-07" &&
      !week.review.comparison
  );
  const detail = await ask("这只股票同期交易流水", versus);
  assert.ok(
    detail.text.includes("L1") &&
      detail.text.includes("2026-12-08") &&
      !detail.charts,
    detail.text
  );
  assert.deepEqual(comparison(detail).earlier, comparison(versus).earlier);
  const month = await ask("所选月交易流水", all);
  assert.ok(
    month.review?.kind === "ths" &&
      month.review.view === "trades" &&
      !month.review.comparison
  );
});
test("numbered choices only select the filtered page, with unsupported or multiple references rejected", async () => {
  const data = sample(8);
  const first = await ask(movement, undefined, data);
  assert.deepEqual(comparison(first).choices, [1, 2, 3, 4, 5, 6]);
  const page = await ask("下一页", first, data);
  assert.deepEqual(comparison(page).choices, [7, 8, 9, 10]);
  const selected = await ask("B7", page, data);
  assert.equal(selected.charts?.[0]?.items.length, 1);
  assert.deepEqual(values(selected), [values(page)?.[0]]);
  const bad = await Promise.all(
    ["B1", "B7和B8", "B7 000005", "B8账户2"].map((q) => ask(q, page, data))
  );
  for (const result of bad) {
    assert.ok(!result.charts && result.text.includes("编号"), result.text);
  }
  assert.ok(
    first.text.includes("未解释差额") && first.text.includes("未能核对"),
    first.text
  );
});
test("a stock code changing markets cannot be carried from a comparison to a position", async () => {
  const data = sample();
  const line = data.accounts[0]?.attribution?.days.at(-1)?.items?.[0];
  assert.ok(line);
  line.market = "HK";
  const report = await ask("上周和这周的收益归因", undefined, data);
  assert.ok(
    !report.charts?.some((c) =>
      c.items.some((r) => r.label.includes("青山制造"))
    )
  );
  const answer = await ask("只看青山制造", report, data);
  assert.ok(answer.text.includes("多个市场") && !answer.charts, answer.text);
});

test("two-period position charts retain both dates and support returning to the selected stock's trades and results", async () => {
  const list = await ask(movement);
  const result = await ask("B1 的同期仓位变化图", list, dec, () =>
    Promise.resolve([snapshot()])
  );
  const chart = result.positionChart;
  assert.ok(chart?.kind === "comparison", result.text);
  assert.deepEqual(
    chart.items.map((r) => [r.start, r.end, r.data?.net]),
    [
      ["2026-12-07", "2026-12-13", "100"],
      ["2026-12-14", "2026-12-16", "0"],
    ]
  );
  assert.equal(chart.snapshotAt, snapshot().importedAt);
  assert.ok(
    chart.items.every(
      (r) => r.data && !r.data.reconciled && !r.data.weightEffects
    )
  );
  const rows = await ask("这只股票的同期交易流水", result);
  assert.equal(rows.timeline?.items[0]?.side, "earlier", rows.text);
  assert.equal(rows.positionChart, undefined);
  const profit = await ask("这只股票的两期盈亏", result);
  assert.deepEqual(values(profit), [["135", "-45"]]);
  assert.equal(profit.positionChart, undefined);
  assert.equal(
    chatResponseSchema.safeParse({
      ...result,
      positionChart: { ...chart, items: [...chart.items].reverse() },
    }).success,
    false
  );
});
