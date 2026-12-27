import assert from "node:assert/strict";
import test from "node:test";
import type { ThsHistoryAccount } from "@milo/contracts";
import { buildThsCalendar } from "./ths-calendar.js";

type Amount = string | null;
type Evidence = NonNullable<ThsHistoryAccount["attribution"]>["days"][number];
const privateFields = /private|77777|88888|99999/u;
const first = "2024-02-01";
const second = "2024-02-02";
const third = "2024-02-03";
const end = "2024-02-29";

function item(profit: Amount, i: number) {
  return {
    symbol: `private-${i}`,
    name: "private-name",
    type: "stock",
    market: "SZ",
    profit,
  };
}

function day(
  date: string,
  profit: Amount,
  items: Amount[] = [profit]
): Evidence {
  return { date, profit, items: items.map(item) };
}

function daily(date: string, profit: Amount) {
  return { date, profit, netAsset: null, netValue: null, asset: "77777" };
}

function book(...days: Evidence[]): ThsHistoryAccount {
  return {
    kind: "stock",
    name: "private-label",
    externalId: "private-id",
    currency: "CNY",
    sourceAsOf: null,
    cash: null,
    profit: "99999",
    cleared: [],
    transactions: [],
    daily: days.map((d) => daily(d.date, d.profit)),
    attribution: { total: "88888", items: [item("77777", 0)], days },
  };
}

function entry(date: string, operation = "买入") {
  return {
    date,
    operation,
    name: "private-name",
    symbol: "private-code",
    note: "private-note",
    amount: "77777",
    quantity: null,
    price: null,
    fee: null,
    cost: null,
  };
}

function calendar(input: ThsHistoryAccount, through = end) {
  const snapshot = structuredClone(input);
  const result = buildThsCalendar(input, through);
  assert.deepEqual(input, snapshot);
  assert.doesNotMatch(JSON.stringify(result), privateFields);
  return result;
}

test("include only recorded dates through the cutoff, count every entry and keep both daily sources separate", () => {
  const previous = "2024-01-31";
  const input = book(day(end, "99"), day(second, "18"), day(previous, "10"));
  input.daily = [
    daily(previous, "10"),
    daily(end, "99"),
    daily(first, "+2.500"),
  ];
  input.transactions = [
    entry(end),
    entry(third),
    entry(first),
    entry(previous),
    entry(third),
    entry(third, "转入"),
  ];
  const result = calendar(input, third);
  assert.deepEqual(result.days, [
    {
      date: first,
      profit: "2.5",
      calendarProfit: null,
      entries: 1,
      status: "incomplete",
    },
    {
      date: second,
      profit: null,
      calendarProfit: "18",
      entries: 0,
      status: "incomplete",
    },
    {
      date: third,
      profit: null,
      calendarProfit: null,
      entries: 3,
      status: "incomplete",
    },
  ]);
  assert.deepEqual([result.gains, result.losses, result.flat], [1, 0, 0]);
  assert.deepEqual(result.best, [first]);
  assert.deepEqual(result.worst, []);
  assert.ok(result.note.includes("不补零"));
});

test("signed extremes retain every exact tie in date order, with no rounded ties or invented trading days", () => {
  const amount = "9007199254740993.001";
  const result = calendar(
    book(
      day(end, "-3.500"),
      day("2024-02-15", "-0.00"),
      day("2024-02-07", "-3.5"),
      day("2024-02-06", "-3.4999"),
      day(third, amount),
      day(second, `${amount}0`),
      day(first, "9007199254740993.0009")
    )
  );
  assert.equal(result.note, "");
  assert.equal(result.days.length, 7);
  assert.ok(result.days.every((d) => d.status === "matched"));
  assert.deepEqual([result.gains, result.losses, result.flat], [3, 3, 1]);
  assert.deepEqual(result.best, [second, third]);
  assert.deepEqual(result.worst, ["2024-02-07", end]);
  const zero = calendar(book(day(end, "0")));
  assert.deepEqual(zero.best, []);
  assert.deepEqual(zero.worst, []);
  assert.equal(zero.flat, 1);
});

test("reconcile all three pairs, including explicit conflicts when the remaining source is absent", () => {
  const fourth = "2024-02-04";
  const input = book(
    day(first, "4", []),
    day(second, "7", ["3", "5"]),
    day(third, null, ["9"]),
    day(fourth, "1", ["0.996"]),
    day(end, "0.01", ["0.004", "0.004", "0.002"])
  );
  input.daily = [
    daily(first, "-3"),
    daily(third, "5"),
    daily(fourth, "1.004"),
    daily(end, "1e-2"),
  ];
  const result = calendar(input);
  assert.deepEqual(
    result.days.map((d) => d.status),
    ["mismatch", "mismatch", "mismatch", "mismatch", "matched"]
  );
  assert.equal(result.days[0]?.profit, "-3");
  assert.equal(result.days[0]?.calendarProfit, "4");
  assert.equal(result.days.at(-1)?.profit, "0.01");
  assert.deepEqual(result.best, [third]);
  assert.deepEqual(result.worst, [first]);
  assert.deepEqual([result.gains, result.losses, result.flat], [3, 1, 0]);
  assert.ok(result.note.includes("不一致"));
});

test("missing, legacy and partial instrument lists never imply a zero subtotal or a complete match", () => {
  const input = book(
    day(first, "0", []),
    { date: second, profit: "-1" },
    day(third, "3", ["7", null]),
    day(end, "3", ["3", null])
  );
  const result = calendar(input);
  assert.ok(result.days.every((d) => d.status === "incomplete"));
  assert.ok(result.note.includes("明细"));
  const legacy = calendar({ ...input, attribution: undefined });
  assert.ok(
    legacy.days.every(
      (d) => d.calendarProfit === null && d.status === "incomplete"
    )
  );
  assert.deepEqual(legacy.best, [third, end]);
  assert.equal(legacy.flat, 1);
});

test("invalid amounts and duplicate daily totals cannot overwrite an independent source", () => {
  for (const invalid of [
    null,
    "NaN",
    "0x10",
    "1e9999",
    "1e-99999999999999",
    "9".repeat(81),
  ]) {
    const input = book(
      day(first, "1"),
      day(second, invalid),
      day(third, "2", [invalid]),
      day(end, "4")
    );
    input.daily = [
      daily(first, invalid),
      daily(second, "-2"),
      daily(third, "2"),
      daily(end, "4"),
      daily(end, "5"),
    ];
    const result = calendar(input);
    assert.deepEqual(
      result.days.map((d) => [d.profit, d.calendarProfit]),
      [
        [null, "1"],
        ["-2", null],
        ["2", "2"],
        [null, "4"],
      ]
    );
    assert.ok(result.days.every((d) => d.status === "incomplete"));
    assert.deepEqual([result.gains, result.losses, result.flat], [1, 1, 0]);
  }
});

test("outside-period profit is suppressed for both sources while dated transactions remain visible", () => {
  const input = book(day(first, "50"), day(second, "-20"));
  input.profitUnavailable = "outside-period";
  input.transactions = [entry(first), entry(end)];
  const result = calendar(input);
  assert.deepEqual(
    result.days.map((d) => d.entries),
    [1, 0, 1]
  );
  assert.ok(
    result.days.every(
      (d) =>
        d.profit === null &&
        d.calendarProfit === null &&
        d.status === "incomplete"
    )
  );
  assert.deepEqual([result.gains, result.losses, result.flat], [0, 0, 0]);
  assert.deepEqual([result.best, result.worst], [[], []]);
  assert.ok(result.note.includes("净值日期"));
});

test("an empty month or invalid date does not fabricate a flat day", () => {
  const result = calendar(book(day("2024-02-00", "8"), day("2024-01-31", "9")));
  assert.deepEqual(result.days, []);
  assert.equal(result.flat, 0);
  assert.ok(result.note.includes("没有"));
  const invalid = calendar(book(day(first, "2")), "2024-02-30");
  assert.deepEqual(invalid.days, []);
  assert.ok(invalid.note.includes("日期"));
});
