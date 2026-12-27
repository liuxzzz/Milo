import assert from "node:assert/strict";
import test from "node:test";
import type { ThsHistoryAccount } from "@milo/contracts";
import {
  replayThsCycle,
  thsCurrencyCode,
  thsTradeSide,
  traceThsQuantity,
} from "./ths-cycle.js";

type Transaction = ThsHistoryAccount["transactions"][number];
type Closed = NonNullable<ThsHistoryAccount["cleared"]>[number];

const buy: Transaction = {
  symbol: "000001",
  name: "样例",
  date: "2025-12-23",
  operation: "买入",
  quantity: "3",
  price: "10",
  amount: "30",
  fee: "0.3",
  cost: "99999",
  note: "private-note",
};
const sell: Transaction = {
  ...buy,
  date: "2026-01-02",
  operation: "卖出",
  quantity: "1",
  price: "11",
  amount: "11",
  fee: "0.1",
};
const add: Transaction = {
  ...buy,
  date: "2026-01-05",
  operation: "证券买入",
  quantity: "2",
  price: "13",
  amount: "26",
  fee: "0.2",
};
const close: Transaction = {
  ...sell,
  date: "2026-01-06",
  operation: "普通卖出",
  quantity: "4",
  price: "14",
  amount: "56",
  fee: "0.4",
};
const rows = [buy, sell, add, close];
const closed: Closed = {
  symbol: buy.symbol,
  name: buy.name,
  openDate: buy.date,
  closeDate: close.date,
  profit: "10",
  fee: "1",
  buyPrice: null,
  sellPrice: null,
};
const hidden = /private|99999|000001/u;
function rejected(
  entries = rows,
  record = closed,
  currency: string | null = "CNY"
) {
  const result = replayThsCycle(entries, record, currency);
  assert.ok(!result.ok);
  assert.doesNotMatch(result.reason, hidden);
  assert.deepEqual(Object.keys(result).sort(), ["ok", "reason"]);
  return result.reason;
}

test("moving average includes fees once and follows a partial sale and another purchase", () => {
  const original = structuredClone(rows);
  const result = replayThsCycle(rows, closed, "CNY");
  assert.ok(result.ok);
  assert.deepEqual(rows, original);
  assert.equal(result.bought.toString(), "5");
  assert.equal(result.sold.toString(), "5");
  assert.equal(result.fees.toString(), "1");
  assert.equal(result.profit.toString(), "10");
  assert.deepEqual(result.cycles, [
    {
      first: 1,
      last: 4,
      bought: result.bought,
      sold: result.sold,
      fees: result.fees,
      profit: result.profit,
    },
  ]);
  assert.deepEqual(
    replayThsCycle(rows, { ...closed, cycleCount: 1 }, "CNY"),
    result
  );
  assert.deepEqual(
    result.effects.map(({ side, before, after, basis, realized }) => [
      side,
      before.toString(),
      after.toString(),
      basis.toString(),
      realized === null ? null : realized.toString(),
    ]),
    [
      ["买入", "0", "3", "30.3", null],
      ["卖出", "3", "2", "10.1", "0.8"],
      ["买入", "2", "4", "26.2", null],
      ["卖出", "4", "0", "46.4", "9.2"],
    ]
  );
  const signed = [
    { ...buy, amount: "-30.3", cost: null },
    { ...sell, amount: "10.90" },
    { ...add, amount: "-26" },
    { ...close, amount: "55.6" },
  ];
  assert.deepEqual(replayThsCycle(signed, closed, "CNY"), result);
});

test("a final sale consumes the remaining basis without rounding intermediate allocations", () => {
  const third = replayThsCycle(
    [
      { ...buy, price: "1", amount: "3", fee: "1" },
      { ...sell, price: "1", amount: "1", fee: "0" },
      { ...close, quantity: "2", price: "1", amount: "2", fee: "0" },
    ],
    { ...closed, profit: "-1" },
    "USD"
  );
  assert.ok(third.ok);
  const [, first, last] = third.effects;
  assert.ok(first && last);
  assert.equal(first.basis.toFixed(12), "1.333333333333");
  assert.ok(first.basis.plus(last.basis).eq(4));
  assert.equal(third.profit.toString(), "-1");

  const large = "9007199254740993";
  const precise = replayThsCycle(
    [
      { ...buy, price: large, quantity: "1", amount: large, fee: "0.004" },
      { ...close, price: large, quantity: "1", amount: large, fee: "0.004" },
    ],
    { ...closed, fee: "0.01", profit: "-0.01" },
    "HKD"
  );
  assert.ok(precise.ok);
  assert.equal(precise.fees.toString(), "0.008");
  assert.equal(precise.profit.toString(), "-0.008");
});

test("only recognized currency codes can authorize monetary replay", () => {
  for (const currency of [
    null,
    "",
    "  ",
    "--",
    "未知",
    "XXX",
    " xyz ",
    "XTS",
    "uſd",
  ]) {
    assert.equal(thsCurrencyCode(currency), null);
    assert.ok(rejected(rows, closed, currency).includes("币种"));
  }
  for (const currency of ["cny", " USD ", "HkD", "XAF"]) {
    assert.equal(thsCurrencyCode(currency), currency.trim().toUpperCase());
    assert.ok(replayThsCycle(rows, closed, currency).ok);
  }
});

test("missing identifiers, invalid dates, gaps at the endpoints and unordered fills fail closed", () => {
  rejected([], closed);
  rejected(rows, { ...closed, symbol: null });
  rejected(rows, { ...closed, symbol: "000002" });
  rejected([{ ...buy, symbol: null }, sell, add, close]);
  rejected(rows.slice(1));
  rejected(rows.slice(0, -1));
  rejected([buy, add, sell, close]);
  rejected([buy, { ...sell, date: "2025-12-32" }, add, close]);
  assert.ok(
    rejected([buy, { ...sell, date: buy.date }, add, close]).includes("同日")
  );
});

test("oversells, early liquidation and residual positions cannot produce per-trade results", () => {
  // Buy and sell totals alone can agree despite a temporarily negative holding.
  const tooMuch = { ...sell, quantity: "4", amount: "44" };
  const last = { ...close, quantity: "1", amount: "14" };
  assert.ok(
    rejected([buy, tooMuch, add, last], { ...closed, profit: "1" }).includes(
      "超过"
    )
  );
  assert.ok(
    rejected(
      [
        buy,
        { ...sell, quantity: "3", amount: "33" },
        add,
        { ...close, quantity: "2", amount: "28" },
      ],
      { ...closed, profit: "4" }
    ).includes("归零")
  );
  assert.ok(rejected([buy, sell, add, last]).includes("剩余"));
});

test("strict trade types, signed net amounts and closing totals must all reconcile", () => {
  assert.equal(thsTradeSide("证券买入"), "买入");
  assert.equal(thsTradeSide("普通卖出"), "卖出");
  for (const operation of [
    "融资买入",
    "申购",
    "转入",
    "分红",
    "卖出撤单",
    "private-action",
  ]) {
    assert.equal(thsTradeSide(operation), undefined);
    rejected([{ ...buy, operation }, sell, add, close]);
  }
  for (const patch of [
    { quantity: "-3" },
    { quantity: "0" },
    { quantity: null },
    { price: null },
    { price: "-1" },
    { price: "0" },
    { amount: null },
    { amount: "30.3" },
    { amount: "30.001" },
    { fee: null },
    { fee: "-0.3" },
    { fee: "private-secret" },
    { price: "1e99999" },
    { quantity: "1e-99999999999999999999" },
    { fee: "NaN" },
    { amount: "Infinity" },
  ]) {
    rejected([{ ...buy, ...patch }, sell, add, close]);
  }
  rejected([buy, { ...sell, amount: "-10.9" }, add, close]);
  for (const patch of [
    { fee: null },
    { profit: null },
    { fee: "-1" },
    { profit: "10.005" },
    { fee: "1.01" },
  ]) {
    rejected(rows, { ...closed, ...patch });
  }
  // Both fees round to 1.00, but their discrepancy is almost a full cent.
  rejected([{ ...buy, fee: "0.296" }, sell, add, close], {
    ...closed,
    fee: "1.004",
  });
});

test("quantity tracing ignores monetary evidence and exposes no monetary result", () => {
  const noMoney = rows.map((row) => ({
    ...row,
    price: null,
    amount: null,
    fee: null,
    cost: null,
  }));
  const partial = { ...closed, profit: null, fee: null };
  const trace = traceThsQuantity(noMoney, partial);
  assert.ok(trace.ok);
  assert.equal(trace.bought.toString(), "5");
  assert.equal(trace.sold.toString(), "5");
  assert.deepEqual(Object.keys(trace).sort(), [
    "bought",
    "cycles",
    "effects",
    "ok",
    "sold",
  ]);
  assert.deepEqual(trace.cycles, [
    { first: 1, last: 4, bought: trace.bought, sold: trace.sold },
  ]);
  assert.deepEqual(
    trace.effects.map(({ side, before, after }) => [
      side,
      before.toString(),
      after.toString(),
    ]),
    [
      ["买入", "0", "3"],
      ["卖出", "3", "2"],
      ["买入", "2", "4"],
      ["卖出", "4", "0"],
    ]
  );
  for (const step of trace.effects) {
    assert.deepEqual(Object.keys(step).sort(), ["after", "before", "side"]);
  }
  assert.deepEqual(traceThsQuantity(rows, closed), trace);
  assert.deepEqual(
    traceThsQuantity(
      [{ ...buy, amount: "-222", fee: "1e999999" }, sell, add, close],
      closed
    ),
    trace
  );
  rejected(noMoney, partial, null);
  rejected(noMoney, partial, "CNY");
  rejected(rows, closed, null);
});

test("unit-only tracing still rejects invalid order, identity, operations and impossible balances", () => {
  for (const entries of [
    [],
    rows.slice(0, -1),
    [buy, add, sell, close],
    [buy, { ...sell, date: buy.date }, add, close],
    [buy, { ...sell, quantity: "4" }, add, close],
    [buy, { ...sell, quantity: "3" }, add, close],
    [buy, sell, add, { ...close, quantity: "3" }],
    [buy, { ...sell, operation: "分红" }, add, close],
    [buy, { ...sell, symbol: "000003" }, add, close],
    ...[null, "0", "-1", "1e-99999999999999999999999"].map((quantity) => [
      { ...buy, quantity },
      sell,
      add,
      close,
    ]),
  ]) {
    assert.deepEqual(
      traceThsQuantity(entries, closed),
      replayThsCycle(entries, closed, "CNY")
    );
    assert.equal(traceThsQuantity(entries, closed).ok, false);
  }
});

const reopen: Transaction = {
  ...buy,
  date: "2026-01-07",
  price: "2",
  fee: "0.01",
  amount: "-6.01",
};
const trim: Transaction = {
  ...sell,
  date: "2026-01-08",
  price: "1",
  fee: "0.01",
  amount: "0.99",
};
const exit: Transaction = {
  ...close,
  date: "2026-01-09",
  quantity: "2",
  price: "2",
  fee: "0.02",
  amount: "3.98",
};
const grouped = [...rows, reopen, trim, exit];
const summary: Closed = {
  ...closed,
  closeDate: exit.date,
  cycleCount: 2,
  fee: "1.04",
  profit: "8.96",
};

test("multiple verified cycles retain global fill numbers and restart the moving basis after each close", () => {
  const source = structuredClone(grouped);
  const result = replayThsCycle(grouped, summary, "CNY");
  assert.ok(result.ok);
  assert.deepEqual(grouped, source);
  assert.deepEqual(
    result.cycles.map(({ first, last, bought, sold, fees, profit }) => [
      first,
      last,
      bought.toString(),
      sold.toString(),
      fees.toString(),
      profit.toString(),
    ]),
    [
      [1, 4, "5", "5", "1", "10"],
      [5, 7, "3", "3", "0.04", "-1.04"],
    ]
  );
  assert.equal(result.bought.toString(), "8");
  assert.equal(result.sold.toString(), "8");
  assert.equal(result.fees.toString(), "1.04");
  assert.equal(result.profit.toString(), "8.96");
  assert.equal(result.effects.length, 7);
  const [opened, partial, finalSale] = result.effects.slice(4);
  assert.ok(opened && partial && finalSale);
  assert.ok(opened.before.isZero() && finalSale.after.isZero());
  assert.equal(opened.basis.toString(), "6.01");
  assert.equal(partial.basis.toFixed(10), "2.0033333333");
  assert.ok(partial.basis.plus(finalSale.basis).eq(opened.basis));
  assert.ok(partial.realized && finalSale.realized);
  assert.ok(partial.realized.plus(finalSale.realized).eq("-1.04"));
});

test("repeated fractional lots close exactly without borrowing quantity from an earlier cycle", () => {
  const lots = ["1e-60", "9007199254740993", "0.3"];
  const fills = lots.flatMap((quantity, i) => [
    { ...buy, quantity, date: `2026-01-0${2 * i + 1}` },
    { ...sell, quantity, date: `2026-01-0${2 * i + 2}` },
  ]);
  const record = {
    ...closed,
    openDate: "2026-01-01",
    closeDate: "2026-01-06",
    cycleCount: 3,
  };
  const trace = traceThsQuantity(fills, record);
  assert.ok(trace.ok);
  assert.equal(trace.cycles.length, lots.length);
  for (const [i, cycle] of trace.cycles.entries()) {
    assert.equal(cycle.first, 2 * i + 1);
    assert.equal(cycle.last, 2 * i + 2);
    assert.ok(cycle.bought.eq(lots[i] ?? "0") && cycle.sold.eq(cycle.bought));
  }
  assert.ok(rejected(fills, { ...record, cycleCount: 2 }).includes("归零次数"));
});

test("the number of complete flat positions must match the reported count regardless of final balance", () => {
  for (const cycleCount of [
    0,
    -1,
    1.5,
    3,
    Number.MAX_SAFE_INTEGER,
    Number.NaN,
  ]) {
    const record = { ...summary, cycleCount };
    const failure = traceThsQuantity(grouped, record);
    assert.ok(!failure.ok);
    assert.ok(failure.reason.includes("归零次数"));
    assert.deepEqual(replayThsCycle(grouped, record, "CNY"), failure);
  }
  assert.equal(
    rejected(grouped, { ...summary, cycleCount: 1 }),
    "持仓在清仓日前已归零，不能将多段持仓合并。"
  );
  assert.ok(rejected(rows, { ...closed, cycleCount: 2 }).includes("归零次数"));
});

test("same-day reopenings, oversells, residual units and non-trades invalidate the entire group", () => {
  for (const [tail, reason] of [
    [[{ ...reopen, date: close.date }, trim, exit], "同日"],
    [[{ ...reopen, date: trim.date }, trim, exit], "同日"],
    [[trim, reopen, exit], "日期"],
    [[{ ...reopen, operation: "转入" }, trim, exit], "普通买卖"],
    [[reopen, { ...trim, operation: "分红" }, exit], "普通买卖"],
    [[reopen, { ...trim, quantity: "4" }, exit], "超过"],
    [[reopen, trim, { ...exit, quantity: "1" }], "剩余"],
    [[reopen, trim, { ...exit, symbol: "000002" }], "证券代码"],
    [[reopen, trim, { ...exit, date: "2026-01-10" }], "首末笔"],
  ] as const) {
    const entries = [...rows, ...tail];
    const failure = traceThsQuantity(entries, summary);
    assert.ok(!failure.ok && failure.reason.includes(reason), reason);
    assert.deepEqual(replayThsCycle(entries, summary, "CNY"), failure);
  }
});

test("quantity groups survive missing money but cash results are atomic across all cycles", () => {
  const trace = traceThsQuantity(grouped, summary);
  assert.ok(trace.ok);
  assert.equal(trace.cycles.length, 2);
  for (const cycle of trace.cycles) {
    assert.deepEqual(Object.keys(cycle).sort(), [
      "bought",
      "first",
      "last",
      "sold",
    ]);
  }
  for (const patch of [
    { amount: "3.99" },
    { price: null },
    { fee: null },
    { fee: "-0.01" },
  ]) {
    const failed = [...rows, reopen, trim, { ...exit, ...patch }];
    assert.deepEqual(traceThsQuantity(failed, summary), trace);
    rejected(failed, summary);
  }
  rejected(grouped, summary, null);
  for (const patch of [
    { fee: null },
    { profit: null },
    { fee: "1" },
    { profit: "10" },
  ]) {
    rejected(grouped, { ...summary, ...patch });
  }
});

test("reconcile sub-cent cash and fees only after summing every cycle at full precision", () => {
  const price = "9007199254740993";
  const fills = [buy, sell, add, close].map((row) => ({
    ...row,
    quantity: "1",
    price,
    amount: price,
    fee: "0.002",
  }));
  const record = { ...closed, cycleCount: 2, fee: "0.01", profit: "-0.01" };
  const result = replayThsCycle(fills, record, "HKD");
  assert.ok(result.ok);
  assert.equal(result.fees.toString(), "0.008");
  assert.equal(result.profit.toString(), "-0.008");
  assert.equal(result.cycles.length, 2);
  for (const cycle of result.cycles) {
    assert.equal(cycle.fees.toString(), "0.004");
    assert.equal(cycle.profit.toString(), "-0.004");
  }
  // Either rounded totals differ or their difference is at least half a cent.
  for (const discrepancy of ["0.004", "0.013", "0.014"]) {
    assert.ok(
      rejected(fills, { ...record, fee: discrepancy }).includes("费用合计")
    );
    assert.ok(
      rejected(fills, { ...record, profit: `-${discrepancy}` }).includes(
        "复算盈亏"
      )
    );
  }
});
