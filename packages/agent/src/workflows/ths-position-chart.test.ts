import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type ChatResponse,
  chatRequestSchema,
  chatResponseSchema,
  type LedgerAccountList,
  type LedgerHolding,
  ledgerAccountListSchema,
  positionStepLimit,
  type StoredThsMonth,
  type ThsHistoryAccount,
  thsMonthSchema,
} from "@milo/contracts";
import { localReview } from "./local-review.js";

type Transactions = ThsHistoryAccount["transactions"];
const today = "2026-12-18";
const before = "2026-11-30";
const sunday = "2026-12-13";
const security = { symbol: "600121", name: "沿海材料" };
const identity = {
  externalId: "fund_key:private-a",
  name: "private-name",
  currency: "CNY",
};
const initial: LedgerHolding = {
  ...security,
  currency: "CNY",
  quantity: "2",
  marketValue: "20",
  costPrice: "10",
};
const final = { ...initial, quantity: "3", marketValue: "36" };

function trade(date: string, units: number): Transactions[number] {
  return {
    ...security,
    date,
    operation: units > 0 ? "买入" : "卖出",
    quantity: String(Math.abs(units)),
    price: "11",
    amount: String(-units * 11),
    fee: "0",
    cost: "898989",
    note: "private-note",
  };
}
const buy = trade("2026-12-15", 2);
const sell = trade("2026-12-17", -1);

function history(
  rows: Transactions,
  through = today,
  endAsset = "240"
): StoredThsMonth {
  const account: ThsHistoryAccount = {
    ...identity,
    kind: "stock",
    sourceAsOf: null,
    transactions: rows,
    cleared: [],
    profit: null,
    cash: {
      startAsset: "200",
      endAsset,
      moneyIn: null,
      moneyOut: null,
      bonus: null,
      profit: null,
    },
    daily:
      through === today
        ? [
            {
              date: sunday,
              asset: "200",
              netAsset: null,
              netValue: null,
              profit: null,
            },
          ]
        : [],
  };
  return {
    ...thsMonthSchema.parse({
      month: through.slice(0, 7),
      through,
      accounts: [account],
    }),
    revision: randomUUID(),
    importedAt: `${through}T12:00:00.000Z`,
  };
}

function snapshot(
  date: string,
  totalAsset: string,
  ...holdings: LedgerHolding[]
) {
  return ledgerAccountListSchema.parse({
    source: "ths",
    importedAt: `${date}T09:00:00.000Z`,
    accounts: [
      {
        ...identity,
        sourceAsOf: date,
        holdingsImported: true,
        totalAsset,
        holdings,
      },
    ],
  });
}
const opening = snapshot(before, "200", initial);
const closing = snapshot(today, "240", final);
const december = history([sell, buy]);
const unexpected = () =>
  assert.fail("unexpected model, CSV or portfolio access");
const privateData = /private|fund_key|898989/u;

interface Options {
  anchor?: StoredThsMonth;
  earlier?: StoredThsMonth;
  snapshots?: LedgerAccountList[];
}
function session({
  anchor = december,
  earlier,
  snapshots = [closing, opening],
}: Options = {}) {
  return async (question = "仓位变化图", prior?: ChatResponse) => {
    const request = chatRequestSchema.parse({
      local: true,
      historyMonth: anchor.month,
      review: prior?.review,
      messages: [{ role: "user", content: question }],
    });
    const answer = chatResponseSchema.parse(
      await localReview(
        request,
        {
          history: (month) => {
            assert.equal(month, anchor.month);
            return Promise.resolve(anchor);
          },
          historyRange: (first, last) => {
            assert.ok(earlier);
            assert.equal(first, earlier.month);
            assert.equal(last, anchor.month);
            return Promise.resolve([earlier, anchor]);
          },
          positionSnapshots: () => Promise.resolve(snapshots),
          journal: unexpected,
          snapshots: unexpected,
          plan: unexpected,
        },
        new AbortController().signal,
        today
      )
    );
    assert.doesNotMatch(JSON.stringify(answer), privateData);
    return answer;
  };
}

function detail({ text, positionChart: chart, review }: ChatResponse) {
  assert.ok(review?.kind === "ths" && review.view === "positions", text);
  assert.equal(chart?.kind, "detail", text);
  assert.equal(chart.count, 1);
  assert.equal(chart.snapshotAt, review.position?.snapshotAt);
  const [row] = chart.items;
  assert.ok(row?.data, text);
  assert.equal(row.account, 1);
  assert.equal(row.symbol, security.symbol);
  assert.equal(row.start, review.period?.start);
  assert.equal(row.end, review.period?.end);
  return row.data;
}

test("weekly P1 binds both snapshots and attributes weight to net purchases, unit value and account assets", async () => {
  const other = { ...initial, symbol: "600122", name: "盛川能源" };
  const ask = session({
    snapshots: [
      snapshot(today, "240", final, other),
      snapshot(sunday, "200", initial, other),
    ],
  });
  const list = await ask("这周的仓位变化图");
  assert.equal(list.positionChart?.items[0]?.ref, "P1", list.text);
  const answer = await ask("P1", list);
  const d = detail(answer);
  assert.equal(answer.positionChart?.snapshotAt, closing.importedAt);
  assert.equal(answer.positionChart?.items[0]?.start, "2026-12-14");
  assert.equal(answer.positionChart?.items[0]?.end, today);
  assert.ok(!JSON.stringify(answer.positionChart).includes(other.symbol));
  assert.ok(d.reconciled);
  assert.deepEqual([d.trades, d.bought, d.sold, d.net], [2, "2", "1", "1"]);
  assert.deepEqual(d.steps, [
    { date: buy.date, action: "加仓", before: "2", after: "4" },
    { date: sell.date, action: "减仓", before: "4", after: "3" },
  ]);
  const unit = { currency: "CNY", accountCurrency: "CNY" };
  assert.deepEqual(d.opening, {
    ...unit,
    quantity: "2",
    marketValue: "20",
    totalAsset: "200",
    weightPercent: "10",
  });
  assert.deepEqual(d.closing, {
    ...unit,
    quantity: "3",
    marketValue: "36",
    totalAsset: "240",
    weightPercent: "15",
  });
  assert.deepEqual(d.valuation, {
    change: "16",
    quantityEffect: "10",
    unitValueEffect: "6",
  });
  assert.equal(d.weightChange, "5");
  assert.deepEqual(d.weightEffects, {
    quantityEffect: "5",
    unitValueEffect: "3",
    assetEffect: "-3",
  });
  for (const expected of [
    "+5.00 个百分点",
    "+3.00 个百分点",
    "-3.00 个百分点",
    "四舍五入",
  ]) {
    assert.ok(answer.text.includes(expected), answer.text);
  }
});

test("missing currency preserves verified quantities but never assigns monetary or percentage effects", async () => {
  const missing = snapshot(today, "240", { ...final, currency: null });
  const answer = await session({ snapshots: [missing, opening] })();
  const d = detail(answer);
  assert.ok(d.reconciled);
  assert.equal(d.steps.length, 2);
  assert.equal(d.closing?.quantity, "3");
  assert.equal(d.closing?.currency, null);
  assert.equal(d.closing?.weightPercent, null);
  assert.equal(d.valuation, null);
  assert.equal(d.weightChange, null);
  assert.equal(d.weightEffects, null);
  assert.ok(answer.text.includes("币种") && !answer.text.includes("个百分点"));
});

test("step actions must agree with both balances, including quantities beyond floating-point precision", async () => {
  const position = { ...initial, quantity: "2e-20" };
  const pair = [
    snapshot(today, "240", position),
    snapshot(before, "200", position),
  ];
  const tiny = await session({
    anchor: history([buy, sell].map((row) => ({ ...row, quantity: "1e-38" }))),
    snapshots: pair,
  })();
  const [first, second] = detail(tiny).steps;
  assert.ok(first && second);
  assert.equal(first.after, "2.000000000000000001e-20");
  first.action = "减仓";
  assert.equal(chatResponseSchema.safeParse(tiny).success, false);
  first.action = "加仓";
  first.after = "2.0e-20";
  second.before = first.after;
  assert.equal(chatResponseSchema.safeParse(tiny).success, false);
  const reopened = await session({
    anchor: history([trade(buy.date, -2), trade(sell.date, 3)]),
  })();
  const last = detail(reopened).steps.at(-1);
  assert.ok(last && last.action === "重开");
  last.action = "建仓";
  assert.equal(chatResponseSchema.safeParse(reopened).success, false);
});

test("single-boundary estimates and contradictory quantities never become verified steps or weight changes", async () => {
  const mismatch = snapshot(today, "240", { ...final, quantity: "4" });
  const wrongTotal = snapshot(today, "239", final);
  const [single, contradicted, unverified] = await Promise.all([
    session({ snapshots: [closing] })(),
    session({ snapshots: [mismatch, opening] })(),
    session({ snapshots: [wrongTotal, opening] })(),
  ]);
  assert.equal(detail(single).opening, null);
  assert.equal(detail(single).closing?.quantity, "3");
  assert.equal(detail(contradicted).opening?.weightPercent, "10");
  assert.equal(detail(contradicted).closing?.weightPercent, "15");
  assert.equal(detail(unverified).closing, null);
  for (const reply of [single, contradicted, unverified]) {
    const d = detail(reply);
    assert.equal(d.net, "1");
    assert.equal(d.reconciled, false);
    assert.equal(d.valuation, null);
    assert.deepEqual(d.steps, []);
    assert.equal(d.weightChange, null);
    assert.equal(d.weightEffects, null);
    assert.ok(!reply.text.includes("个百分点"));
  }
});

test("same-day trades reconcile endpoint weights without an invented order", async () => {
  const answer = await session({
    anchor: history([{ ...sell, date: buy.date }, buy]),
  })();
  const d = detail(answer);
  assert.ok(d.reconciled);
  assert.equal(d.trades, 2);
  assert.equal(d.weightChange, "5");
  assert.equal(d.weightEffects?.assetEffect, "-3");
  assert.deepEqual(d.steps, []);
  assert.ok(answer.text.includes("同日"));
});

test("asset growth alone can reduce weight without a trade or a decline in unit value", async () => {
  const answer = await session({
    anchor: history([], today, "250"),
    snapshots: [snapshot(today, "250", initial), opening],
  })();
  const d = detail(answer);
  assert.deepEqual([d.trades, d.net, d.steps], [0, "0", []]);
  assert.equal(d.weightChange, "-2");
  assert.deepEqual(d.weightEffects, {
    quantityEffect: "0",
    unitValueEffect: "0",
    assetEffect: "-2",
  });
  assert.equal(d.valuation?.change, "0");
  assert.ok(answer.text.includes("-2.00 个百分点"));
});

test("an empty complete ending snapshot gives zero weight without fabricating a closing unit value", async () => {
  const answer = await session({
    anchor: history([trade(sell.date, -2)]),
    snapshots: [snapshot(today, "240"), opening],
  })();
  const d = detail(answer);
  assert.equal(d.steps[0]?.action, "清仓");
  assert.equal(d.closing?.quantity, "0");
  assert.equal(d.closing?.weightPercent, "0");
  assert.equal(d.weightChange, "-10");
  assert.equal(d.weightEffects, null);
  assert.equal(d.valuation, null);
});

test("the first 32 verified movements do not replace the actual ending position across two months", async () => {
  const rows = Array.from({ length: 34 }, (_, i) =>
    trade(new Date(Date.UTC(2026, 10, i + 1)).toISOString().slice(0, 10), 1)
  );
  const answer = await session({
    earlier: history(rows.slice(0, 30).reverse(), before),
    anchor: history(rows.slice(30).reverse(), today, "480"),
    snapshots: [
      snapshot(today, "480", { ...final, quantity: "36", marketValue: "360" }),
      snapshot("2026-10-31", "200", initial),
    ],
  })("11月1日到12月18日仓位变化图");
  const d = detail(answer);
  assert.ok(d.reconciled);
  assert.equal(d.trades, 34);
  assert.equal(d.steps.length, positionStepLimit);
  assert.equal(d.steps.length, 32);
  assert.equal(d.steps[0]?.date, "2026-11-01");
  assert.equal(d.steps.at(-1)?.date, "2026-12-02");
  assert.equal(d.steps.at(-1)?.after, "34");
  assert.equal(d.closing?.quantity, "36");
  assert.equal(d.closing?.weightPercent, "75");
  assert.equal(d.weightChange, "65");
});

test("conflicting names for a single code cannot produce an attributed chart", async () => {
  const renamed = snapshot(today, "240", { ...final, name: "另一家证券" });
  const answer = await session({ snapshots: [renamed, opening] })();
  assert.ok(
    answer.text.includes("不同名称") || answer.text.includes("冲突"),
    answer.text
  );
  assert.ok(!answer.text.includes("个百分点"));
  if (answer.positionChart) {
    const [item] = answer.positionChart.items;
    assert.ok(item?.issue);
    assert.equal(item.data, null);
  }
});
