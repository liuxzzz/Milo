import assert from "node:assert/strict";
import test from "node:test";
import type { ThsHistoryAccount } from "@milo/contracts";
import { buildThsDrawdownDays } from "./ths-drawdown-days.js";

type Calendar = NonNullable<ThsHistoryAccount["attribution"]>;
type Day = Calendar["days"][number];
const hidden = /private|987654321|7654321/u;
const from = "2024-01-29";
const peak = "2024-01-30";
const first = "2024-01-31";
const up = "2024-02-01";
const again = "2024-02-02";
const trades = "2024-02-04";
const calendarOnly = "2024-02-05";
const loss = "2024-02-06";
const trough = "2024-02-07";
const end = "2024-02-08";

function daily(date: string, netValue: string, profit: string | null) {
  return { date, netValue, profit, asset: "987654321", netAsset: null };
}
function line(symbol: string, profit: string | null) {
  return { symbol, profit, name: `样例${symbol}`, market: "SZ", type: "stock" };
}
function day(
  date: string,
  profit: string | null,
  items = [line("A", profit)]
): Day {
  return { date, profit, items };
}
function entry(date: string, operation: string) {
  return {
    date,
    operation,
    symbol: "private-symbol",
    name: "private-stock",
    note: "private-note",
    amount: "7654321",
    price: null,
    quantity: null,
    fee: null,
    cost: null,
  };
}
function book(
  rows: ThsHistoryAccount["daily"],
  days: Day[] = []
): ThsHistoryAccount {
  return {
    kind: "stock",
    name: "private-label",
    externalId: "manual_id:private-id",
    sourceAsOf: null,
    currency: "CNY",
    cash: null,
    cleared: [],
    profit: "7654321",
    daily: rows,
    transactions: [],
    attribution: { total: "7654321", items: [line("A", "7654321")], days },
  };
}
const ties = [
  line("D", "2"),
  line("C", "-4.0"),
  line("A", "-4"),
  line("B", "2.00"),
];
const jan = book(
  [daily(first, "90", "-4"), daily(peak, "100", "990"), daily(from, "90", "7")],
  [day(first, "-4", ties), day(peak, "990")]
);
const feb = book(
  [
    daily(up, "0.95", "1"),
    daily(again, "0.94", "1.0"),
    daily(loss, "0.86", "-4"),
    daily(trough, "0.8", "-0.001"),
    daily(end, "1.1", "75"),
  ],
  [
    day(up, "1"),
    { date: again, profit: "1" },
    day(calendarOnly, "80"),
    day(loss, "-7"),
    day(trough, "-0.001"),
    day(end, "75"),
  ]
);
feb.openingNav = { date: first, netValue: "0.9" };
feb.transactions = [
  entry(trades, "买入"),
  entry(trades, "银证转入"),
  entry(up, "卖出"),
  entry(end, "买入"),
];
const months = [feb, jan];

function run(books = months, start = from, through = end) {
  const original = structuredClone(books);
  const result = buildThsDrawdownDays(books, start, through);
  assert.deepEqual(books, original);
  assert.doesNotMatch(JSON.stringify(result), hidden);
  return result;
}
function valid(books = months, start = from, through = end) {
  const result = run(books, start, through);
  if (typeof result === "string") {
    assert.fail(result);
  }
  return result;
}
function reject(books: ThsHistoryAccount[], start = from, through = end) {
  const result = run(books, start, through);
  assert.ok(typeof result === "string" && result.length > 0);
  return result;
}

test("rebased NAV sets peak and trough, only actual observations after peak enter the report", () => {
  const data = valid();
  assert.deepEqual(valid([jan, feb]), data);
  assert.deepEqual(
    [data.start, data.peak, data.trough, data.maxDrawdownPct, data.currency],
    [first, peak, trough, "20", "CNY"]
  );
  assert.deepEqual(
    data.items.map((d) => [
      d.date,
      d.profit,
      d.drawdownPct,
      d.entries,
      d.status,
    ]),
    [
      [first, "-4", "10", 0, "matched"],
      [up, "1", "5", 1, "matched"],
      [again, "1", "6", 0, "incomplete"],
      [trades, null, null, 2, "incomplete"],
      [calendarOnly, null, null, 0, "incomplete"],
      [loss, "-4", "14", 0, "mismatch"],
      [trough, "-0.001", "20", 0, "matched"],
    ]
  );
  assert.deepEqual(data.best, [up, again]);
  assert.deepEqual(data.worst, [first, loss]);
  assert.equal(data.known, 5);
  assert.equal(data.profit, "-6.001");
  assert.deepEqual(data.items[0]?.gain, { ...line("B", "2"), ties: 2 });
  assert.deepEqual(data.items[0]?.drag, { ...line("A", "-4"), ties: 2 });
  assert.equal(data.items[1]?.drag, undefined);
  assert.equal(data.items.at(-1)?.gain, undefined);
  for (const item of data.items.filter((d) => d.status !== "matched")) {
    assert.ok(!(item.drag || item.gain));
  }
});

test("a reference before the requested interval anchors NAV without bringing forward older profits", () => {
  const single = book(
    [daily(up, "9", "99"), daily(loss, "8", null), daily(trough, "7", "0")],
    [day(loss, "-5"), day(trough, "0")]
  );
  single.transactions = [entry(again, "买入"), entry(trades, "卖出")];
  const result = valid([single], trades, trough);
  assert.equal(result.peak, up);
  assert.equal(result.start, trades);
  assert.deepEqual(
    result.items.map((d) => d.date),
    [trades, loss, trough]
  );
  assert.deepEqual(
    [result.known, result.profit, result.best, result.worst],
    [1, "0", [], []]
  );
  assert.ok(result.items.every((d) => !(d.gain || d.drag)));
  const opening = book([daily(trough, "1", null)]);
  opening.openingNav = { date: first, netValue: "2" };
  const noAmount = valid([opening], up, trough);
  assert.equal(noAmount.start, up);
  assert.equal(noAmount.peak, first);
  assert.deepEqual(
    [noAmount.known, noAmount.profit, noAmount.worst, noAmount.best],
    [0, null, [], []]
  );
});

test("a leap-day trade after the last February NAV remains visible through the March trough", () => {
  const before = book([daily("2024-02-28", "2", "100")]);
  before.transactions.push(entry("2024-02-29", "卖出"));
  const after = book([daily("2024-03-01", "1", "-2")]);
  after.openingNav = { date: "2024-02-28", netValue: "2" };
  const data = valid([after, before], "2024-02-28", "2024-03-01");
  assert.equal(data.start, "2024-02-29");
  assert.deepEqual(
    data.items.map((d) => d.drawdownPct),
    [null, "50"]
  );
  assert.deepEqual(data.best, []);
  assert.deepEqual(data.worst, ["2024-03-01"]);
});

test("exact day extrema and leaders retain tiny changes even beyond safe integer precision", () => {
  const large = "9007199254740993.001";
  const input = book(
    [
      daily(up, "5", "-22"),
      daily(again, "4", large),
      daily(trades, "3", "0.001"),
      daily(loss, "2", `-${large}`),
    ],
    [
      day(trades, "0.001", [
        line("Z", "0.001"),
        line("A", "0.000999"),
        line("B", "-0.000999"),
      ]),
    ]
  );
  const result = valid([input], up, loss);
  assert.equal(result.profit, "0.001");
  assert.deepEqual(result.best, [again]);
  assert.deepEqual(result.worst, [loss]);
  assert.deepEqual(result.items[1]?.gain, { ...line("Z", "0.001"), ties: 1 });
});

test("invalid amounts and incomplete subtotals never rank a contribution or turn missing amounts into zero", () => {
  for (const bad of [
    null,
    "NaN",
    "0x10",
    "1e9999",
    "1e-999999999999",
    "9".repeat(81),
  ]) {
    const input = book(
      [
        daily(up, "4", "4"),
        daily(again, "3", bad),
        daily(loss, "2", "-2"),
        daily(trough, "1", "1.004"),
      ],
      [
        day(again, "1"),
        day(loss, "-2", [line("A", "-2"), line("B", bad)]),
        day(trough, "1", [line("A", "0.996")]),
      ]
    );
    const result = valid([input], up, trough);
    assert.deepEqual(
      result.items.map((d) => d.status),
      ["incomplete", "incomplete", "mismatch"]
    );
    assert.equal(result.profit, "-0.996");
    assert.equal(result.known, 2);
    assert.ok(result.items.every((d) => !(d.drag || d.gain)));
  }
});

test("invalid currency, changed account identity, absent NAV bridge, duplicate dates and no drawdown fail closed", () => {
  for (const patch of [
    { kind: "fund" as const },
    { externalId: "private-other" },
    { currency: "HKD" },
    { currency: null },
    { openingNav: undefined },
    { openingNav: { date: peak, netValue: "1" } },
    { profitUnavailable: "outside-period" as const },
  ]) {
    reject([jan, { ...feb, ...patch }]);
  }
  for (const currency of ["XXX", "uſd", "XYZ"]) {
    reject(months.map((m) => ({ ...m, currency })));
  }
  const missing = valid(months.map((m) => ({ ...m, currency: null })));
  assert.equal(missing.currency, null);
  assert.equal(missing.profit, valid().profit);
  assert.deepEqual(valid([{ ...feb, currency: " cny " }, jan]), valid());
  reject([feb]);
  reject([feb, { ...jan, daily: [...jan.daily, daily(peak, "100", "5")] }]);
  reject([jan, jan]);
  reject([jan, feb], end, from);
  assert.ok(
    reject(
      [book([daily(up, "1", "1"), daily(loss, "2", "2")])],
      up,
      loss
    ).includes("没有发生回撤")
  );
});

test("duplicate day totals, duplicate rows and conflicting instrument identities cannot be silently combined", () => {
  const rows = [
    daily(up, "3", "4"),
    daily(again, "2", "2"),
    daily(loss, "1", "2"),
  ];
  const value = line("A", "2");
  for (const days of [
    [day(again, "2"), day(again, "2")],
    [day(again, "2", [line("A", "1"), line("A", "1")])],
    [day(again, "2"), day(loss, "2", [{ ...value, market: "SH" }])],
    [day(again, "2"), day(loss, "2", [{ ...value, type: "fund" }])],
    [day(again, "2", [{ ...value, symbol: "" }])],
  ]) {
    reject([book(rows, days)], up, loss);
  }
  const wrongMonth = book(rows, [day(first, "2")]);
  wrongMonth.transactions.push(entry(first, "买入"));
  reject([wrongMonth], up, loss);
  const contradiction = book(rows, [day(again, "2")]);
  assert.ok(contradiction.attribution);
  contradiction.attribution.items = [{ ...value, market: "SH" }];
  reject([contradiction], up, loss);
});
