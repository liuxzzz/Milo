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

const account = {
  name: "合成账本",
  externalId: "manual_id:private-reduction",
  currency: "CNY",
};
const security = { name: "青山制造", symbol: "001234" };
const privateData = /private-reduction|合成账本|998877|买入依据/u;
const range = "10月1日到11月30日的卖出流水";
const pair = "8月和11月的卖出流水";
const question = "我这笔卖出到底赚了多少？";
const importedAt = "2026-12-01T01:00:00.000Z";
const refreshed = "2026-12-02T01:00:00.000Z";

function fill(date: string, shares: number, price: number, note: string) {
  const fee = Math.abs(shares) / 100;
  return {
    ...security,
    date,
    operation: shares > 0 ? "买入" : "卖出",
    quantity: String(Math.abs(shares)),
    price: String(price),
    fee: String(fee),
    amount: String(-shares * price - fee),
    cost: "998877",
    note,
  };
}

function month(
  through: string,
  startAsset: number,
  endAsset: number,
  transactions: ThsHistoryAccount["transactions"],
  cleared: ThsHistoryAccount["cleared"] = []
): StoredThsMonth {
  const profit = String(endAsset - startAsset);
  const book: ThsHistoryAccount = {
    ...account,
    kind: "stock",
    sourceAsOf: null,
    cash: {
      startAsset: String(startAsset),
      endAsset: String(endAsset),
      moneyIn: "0",
      moneyOut: "0",
      bonus: "0",
      profit,
    },
    daily: [],
    profit,
    transactions,
    cleared,
  };
  return {
    ...thsMonthSchema.parse({
      through,
      month: through.slice(0, 7),
      accounts: [book],
    }),
    revision: randomUUID(),
    importedAt,
  };
}

function point(
  day: string,
  total: number,
  price?: string,
  value = 0
): LedgerAccountList {
  return {
    source: "ths",
    importedAt: `${day}T09:00:00.000Z`,
    accounts: [
      {
        ...account,
        sourceAsOf: `${day}T16:00:00+08:00`,
        totalAsset: String(total),
        holdingsImported: true,
        holdings: price
          ? [
              {
                ...security,
                quantity: "100",
                costPrice: price,
                marketValue: String(value),
                currency: "CNY",
              },
            ]
          : [],
      },
    ],
  };
}

// September is absent. October is part of the continuous query but in
// the gap of the comparison, and the sale filter hides every purchase.
const august = month("2026-08-31", 10_000, 9597, [
  fill("2026-08-19", -100, 18, "前期止损"),
  fill("2026-08-04", 200, 20, "买入依据"),
]);
const october = month("2026-10-31", 10_000, 9997, [
  fill("2026-10-19", -100, 9, "十月减仓"),
  fill("2026-10-12", 200, 10, "买入依据"),
]);
const novemberTrades = [
  fill("2026-11-19", -100, 14, "保留一半"),
  fill("2026-11-05", 100, 12, "买入依据"),
];
const november = month("2026-11-30", 9997, 10_395, novemberTrades);
const months = [august, october, november];
const latest = {
  ...point(november.through, 10_395, "11.01", 1300),
  importedAt,
};
const past = [
  point(october.through, 9997, "10.01", 1100),
  point("2026-09-30", 10_000),
  point(august.through, 9597, "20.01", 1800),
  point("2026-07-31", 10_000),
];
const never = () =>
  assert.fail("Unexpected planner, journal or portfolio read");

function session(
  history = months,
  snapshotAt = importedAt,
  previous = past,
  current: LedgerAccountList = latest
) {
  const reads: string[][] = [];
  async function ask(content: string, prior?: ChatResponse) {
    const request = chatRequestSchema.parse({
      local: true,
      historyMonth: november.month,
      review: prior?.review,
      messages: [{ role: "user", content }],
    });
    const result = await localReview(
      request,
      {
        history: async (key) => history.find((m) => m.month === key) ?? null,
        historyRange: async (a, b) =>
          history.filter((m) => m.month >= a && m.month <= b),
        positionSnapshots: (start, end) => {
          reads.push([start, end]);
          const before = new Date(Date.parse(start) - 86_400_000)
            .toISOString()
            .slice(0, 10);
          const boundaries = previous.filter((snapshot) => {
            const day = snapshot.accounts[0]?.sourceAsOf?.slice(0, 10);
            return day === before || day === end;
          });
          return Promise.resolve([
            { ...current, importedAt: snapshotAt },
            ...boundaries,
          ]);
        },
        snapshots: never,
        journal: never,
        plan: never,
      },
      new AbortController().signal,
      "2026-12-16"
    );
    assert.doesNotMatch(JSON.stringify(result), privateData);
    return chatResponseSchema.parse(result);
  }
  return { ask, reads };
}

function page({ review, text }: ChatResponse) {
  assert.ok(review?.kind === "ths" && review.windowRows, text);
  return review.windowRows;
}

function sale(
  answer: ChatResponse,
  selected: number,
  basis: number,
  profit: number
) {
  const { text } = answer;
  assert.ok(text.includes(`分摊成本 ${basis}.00`), text);
  assert.ok(
    text.includes(`已实现盈亏 ${profit > 0 ? "+" : ""}${profit}.00`),
    text
  );
  const scope = page(answer);
  assert.equal(scope.operation, "卖出");
  assert.equal(scope.selected, selected);
  assert.equal(scope.saleSnapshotAt, importedAt);
  assert.equal(scope.replay, undefined);
}

function calendarMonth(source: StoredThsMonth, type: string, market = "SZ") {
  const data = structuredClone(source);
  const [book] = data.accounts;
  assert.ok(book);
  const items = [{ ...security, market, type, profit: null }];
  book.attribution = {
    total: null,
    items,
    days: book.transactions.map(({ date }) => ({ date, items, profit: null })),
  };
  return data;
}

const positionQuery = "10月1日到11月30日账户1青山制造的仓位变化";
const positionPair = "10月和11月账户1青山制造的仓位变化";

test("stock labels in different languages identify the same cross-month position on the same market", async () => {
  const { ask } = session([
    calendarMonth(october, "股票"),
    calendarMonth(november, "STOCK"),
  ]);
  const position = await ask(positionQuery);
  assert.ok(position.positionChart?.items[0]?.data?.reconciled, position.text);
  assert.ok(position.text.includes("期末剩余成本 1101.00"), position.text);
  sale(await ask("L1 赚了多少", await ask(range)), 1, 1101, 298);
  const compared = await ask(positionPair);
  assert.equal(compared.positionChart?.items.length, 2, compared.text);
  for (const item of compared.positionChart.items) {
    assert.ok(item.data?.reconciled, compared.text);
  }
});

test("stock aliases preserve market and instrument conflicts at both position boundaries", async () => {
  const conflicts = [
    calendarMonth(november, "stock", "SH"),
    calendarMonth(november, "ETF"),
  ];
  await Promise.all(
    conflicts.map(async (other) => {
      const { ask } = session([calendarMonth(october, "股票"), other]);
      const position = await ask(positionQuery);
      assert.equal(position.positionChart?.items[0]?.data, null, position.text);
      const compared = await ask(positionPair);
      assert.equal(compared.positionChart, undefined, compared.text);
      const rejected = await ask("L1 赚了多少", await ask(range));
      assert.ok(!rejected.text.includes("已实现盈亏 +298"), rejected.text);
    })
  );
});

test("a sell-only cross-month L list restores hidden purchases and keeps the selected sale until returning to the list", async () => {
  const { ask, reads } = session();
  const list = await ask(range);
  assert.deepEqual(page(list).choices, [1, 2]);
  const chosen = await ask("L1", list);
  assert.ok(chosen.text.includes("保留一半"), chosen.text);
  const answer = await ask(question, chosen);
  sale(answer, 1, 1101, 298);
  assert.deepEqual(reads, [["2026-10-01", "2026-11-30"]]);
  const follow = await ask("这笔卖出成本呢", answer);
  sale(follow, 1, 1101, 298);
  const back = await ask("返回列表", follow);
  assert.equal(back.text, list.text);
  assert.equal(page(back).selected, undefined);
  assert.equal(page(back).saleSnapshotAt, undefined);
  sale(await ask("L2 赚了多少", back), 2, 1001, -102);
});

test("a comparison L sale uses only its own months and boundary snapshots, including when the latest portfolio belongs to the other side", async () => {
  const { ask, reads } = session();
  const list = await ask(pair);
  assert.deepEqual(page(list).choices, [1, 2]);
  const early = await ask("L2 赚了多少", list);
  sale(early, 2, 2001, -202);
  assert.deepEqual(reads, [["2026-08-01", "2026-08-31"]]);
  const late = await ask("L1 赚了多少", await ask("返回列表", early));
  sale(late, 1, 1101, 298);
  assert.deepEqual(reads, [
    ["2026-08-01", "2026-08-31"],
    ["2026-11-01", "2026-11-30"],
  ]);
});

test("a changed snapshot or month invalidates a pinned open-sale follow-up without disclosing an amount", async () => {
  const { ask } = session();
  const answer = await ask("L1 赚了多少", await ask(pair));
  sale(answer, 1, 1101, 298);
  const newer = session(months, refreshed);
  const updated = await newer.ask(question, answer);
  assert.ok(updated.text.includes("快照已更新"), updated.text);
  const changed = session([
    { ...august, revision: randomUUID() },
    october,
    november,
  ]);
  const stale = await changed.ask(question, answer);
  assert.ok(stale.text.includes("已更新"), stale.text);
  for (const response of [updated, stale]) {
    assert.equal(response.review, undefined);
    assert.equal(response.timeline, undefined);
    assert.ok(!response.text.includes("298.00"), response.text);
  }
});

test("short questions retain a partial sale until switching rows or returning to the timeline", async () => {
  const { ask } = session();
  const list = await ask("10月1日到11月30日的交易时间线");
  const first = await ask("L1", list);
  const checked = await ask("L1 这笔卖出赚了多少", first);
  assert.equal(checked.timeline?.selected, "L1");
  const note = await ask("这笔备注呢", checked);
  assert.equal(page(note).saleSnapshotAt, importedAt);
  const answers = await Promise.all(
    [
      "赚了多少？",
      "盈利多少",
      "分摊成本",
      "卖出净额",
      "已实现盈亏",
      "是赚是亏",
    ].map((text) => ask(text, note))
  );
  for (const answer of answers) {
    assert.ok(answer.text.includes("已实现盈亏 +298.00"), answer.text);
    assert.equal(answer.timeline?.selected, "L1");
  }
  const previous = await ask("L3", checked);
  assert.equal(previous.timeline?.selected, "L3");
  assert.equal(page(previous).saleSnapshotAt, undefined);
  const other = await ask("我赚了多少", previous);
  assert.ok(other.text.includes("已实现盈亏 -102.00"), other.text);
  const back = await ask("返回时间线", checked);
  assert.deepEqual(back.timeline, list.timeline);
  assert.equal(page(back).saleSnapshotAt, undefined);
});

test("an existing legacy closing without its cycle count blocks the snapshot fallback even when positions would otherwise reconcile", async () => {
  const legacy = month(november.through, 9997, 10_395, novemberTrades, [
    {
      ...security,
      openDate: "2026-10-12",
      closeDate: "2026-11-19",
      profit: "196",
      fee: "5",
      buyPrice: null,
      sellPrice: null,
    },
  ]);
  const { ask, reads } = session([october, legacy]);
  const answer = await ask("L1 赚了多少", await ask(range));
  assert.ok(answer.text.includes("缺少清仓次数"), answer.text);
  assert.ok(!answer.text.includes("分摊成本"), answer.text);
  assert.equal(page(answer).saleSnapshotAt, undefined);
  assert.deepEqual(reads, []);
});

test("repeated closing imports with equivalent balances preserve cross-month cost and sale evidence", async () => {
  const prior = point(november.through, 10_395, "11.01", 1300);
  const holding = prior.accounts[0]?.holdings[0];
  assert.ok(holding);
  holding.quantity = "100.00";
  holding.marketValue = "1300.00";
  const { ask } = session(months, importedAt, [prior, ...past]);
  const position = await ask("10月1日到11月30日账户1青山制造的仓位变化");
  assert.ok(position.positionChart?.items[0]?.data?.reconciled, position.text);
  assert.ok(position.text.includes("期末剩余成本 1101.00"), position.text);
  const list = await ask(range);
  sale(await ask("L1 赚了多少", list), 1, 1101, 298);
  holding.costPrice = "11.010";
  const conflict = await ask("L1 赚了多少", list);
  assert.ok(conflict.text.includes("缺少可核对的期末"), conflict.text);
  assert.ok(!conflict.text.includes("298.00"));
});

test("foreign market observations remain available as latest quotes, not opening or closing cost evidence", async () => {
  const { ask } = session([
    calendarMonth(october, "stock", "HK"),
    calendarMonth(november, "stock", "HK"),
  ]);
  const response = await ask(positionQuery);
  assert.ok(
    response.text.includes("最新快照，仅供参考") &&
      response.text.includes("收盘时点"),
    response.text
  );
  assert.ok(response.text.includes("净买入 100"));
  assert.ok(!response.text.includes("期末剩余成本"));
  const item = response.positionChart?.items[0]?.data;
  assert.ok(item && !item.reconciled);
  const pairResult = await ask(positionPair);
  assert.equal(pairResult.positionChart?.items.length, 2);
  for (const row of pairResult.positionChart.items) {
    assert.ok(row.data && !row.data.reconciled);
  }
});

test("a contradictory closing currency cannot be skipped to verify a position or price a sale", async () => {
  const valid = point(november.through, 10_395, "11.01", 1300);
  const conflict = structuredClone(valid);
  const [book] = conflict.accounts;
  const [stock] = book?.holdings ?? [];
  assert.ok(book && stock);
  book.currency = "HKD";
  stock.quantity = "80";
  await Promise.all(
    [
      [valid, conflict],
      [conflict, valid],
    ].map(async ([current, previous]) => {
      assert.ok(current && previous);
      const { ask } = session(months, importedAt, [previous, ...past], current);
      const position = await ask(positionQuery);
      const data = position.positionChart?.items[0]?.data;
      assert.ok(data && !data.reconciled, position.text);
      assert.equal(data.closing, null);
      assert.equal(data.weightChange, null);
      assert.ok(position.text.includes("最新快照，仅供参考"), position.text);
      assert.ok(!position.text.includes("期末剩余成本"));
      const rejected = await ask("L1 赚了多少", await ask(range));
      assert.ok(rejected.text.includes("币种"), rejected.text);
      assert.ok(!rejected.text.includes("298.00"));
      assert.equal(page(rejected).saleSnapshotAt, undefined);
    })
  );
});

test("equivalent currency labels retain sale evidence but an absent account currency cannot supply it", async () => {
  const repeated = point(november.through, 10_395, "11.01", 1300);
  const [book] = repeated.accounts;
  const [stock] = book?.holdings ?? [];
  assert.ok(book && stock);
  book.currency = "cny";
  stock.currency = "cny";
  const { ask } = session(months, importedAt, [repeated, ...past]);
  const list = await ask(range);
  sale(await ask("L1 赚了多少", list), 1, 1101, 298);
  book.currency = null;
  const position = await ask(positionQuery);
  const data = position.positionChart?.items[0]?.data;
  assert.ok(data?.reconciled, position.text);
  assert.equal(data.weightChange, null);
  assert.ok(!position.text.includes("期末剩余成本"));
  const result = await ask("L1 赚了多少", list);
  assert.ok(result.text.includes("币种"), result.text);
  assert.ok(!result.text.includes("298.00"));
});
