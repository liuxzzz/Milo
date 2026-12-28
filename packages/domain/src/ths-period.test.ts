import assert from "node:assert/strict";
import test from "node:test";
import type { ThsHistoryAccount } from "@milo/contracts";
import { contributionRanking } from "./ths-attribution.js";
import { attributeThsPeriod } from "./ths-period.js";

type Calendar = NonNullable<ThsHistoryAccount["attribution"]>;
type Day = Calendar["days"][number];
function item(
  profit: string | null,
  symbol = "000001",
  market = "SZ",
  type = "stock"
) {
  return { symbol, market, type, profit, name: "private-security" };
}
function book(days: Day[], currency: string | null = "CNY"): ThsHistoryAccount {
  return {
    kind: "stock",
    name: "private-name",
    externalId: "private-id",
    currency,
    sourceAsOf: null,
    cash: null,
    profit: "99999",
    transactions: [],
    cleared: [
      {
        name: "private-security",
        symbol: "000001",
        openDate: "2025-07-01",
        closeDate: "2025-12-31",
        profit: "100000",
        fee: null,
        buyPrice: null,
        sellPrice: null,
      },
    ],
    daily: days.map(({ date, profit }) => ({
      date,
      profit,
      asset: null,
      netAsset: null,
      netValue: null,
    })),
    attribution: { total: "88888", items: [item("77777", "monthly")], days },
  };
}
const start = "2025-12-31";
const end = "2026-01-02";
const first: Day = {
  date: start,
  profit: "1.01",
  items: [item("1.006"), item("0.004", "000001", "SH")],
};
const last: Day = {
  date: end,
  profit: "0.99",
  items: [
    { ...item("3.004"), name: "private-new-label" },
    item("-0.004", "000001", "SH"),
    item("-2.01", "000001", "SZ", "fund"),
  ],
};
const old: Day = { date: "2025-12-30", profit: "2048" };
const outside: Day = {
  date: "2026-01-03",
  profit: "33",
  items: [item("33", "outside")],
};
const privateFields = /private|000001|monthly|77777|99999/u;
function period(previous: ThsHistoryAccount, next: ThsHistoryAccount) {
  const result = attributeThsPeriod([previous, next], start, end);
  assert.doesNotMatch(result.note, privateFields);
  return result;
}

test("a year boundary uses in-range daily evidence and keeps market and instrument type distinct", () => {
  const previous = book([first, old]);
  const next = book([outside, last]);
  const result = period(previous, next);
  assert.equal(result.days, 2);
  assert.equal(result.lastDay, end);
  assert.equal(result.note, "");
  const { report } = result;
  assert.ok(report?.reconciled);
  assert.equal(report.total?.toString(), "2");
  assert.equal(report.calendarTotal?.toString(), "2");
  assert.equal(report.subtotal.toString(), "2");
  assert.ok(report.difference?.isZero());
  assert.deepEqual(
    report.lines.map((r) => [r.market, r.type, r.profit.toString()]),
    [
      ["SZ", "stock", "4.01"],
      ["SH", "stock", "0"],
      ["SZ", "fund", "-2.01"],
    ]
  );
  assert.equal(report.lines[0]?.name, "private-new-label");
  assert.deepEqual(
    contributionRanking(report.lines, "loss").map((r) => r.profit.toString()),
    ["-2.01"]
  );
  const single = attributeThsPeriod([previous], start, start);
  assert.equal(single.days, 1);
  assert.equal(single.lastDay, start);
  assert.ok(single.report?.reconciled);
  assert.equal(single.report.total?.toString(), "1.01");
});

test("opposing daily errors never cancel into a reconciled period", () => {
  const previous = book([first]);
  const next = book([last]);
  previous.daily = previous.daily.map((d) => ({ ...d, profit: "1.11" }));
  next.daily = next.daily.map((d) => ({ ...d, profit: "0.89" }));
  const badDaily = period(previous, next);
  const badItems = period(
    book([{ ...first, items: [item("1.11")] }]),
    book([{ ...last, items: [item("0.89")] }])
  );
  for (const { report, note } of [badDaily, badItems]) {
    assert.ok(report?.calendarAgrees);
    assert.equal(report.daysAgree, false);
    assert.equal(report.reconciled, false);
    assert.ok(report.difference?.isZero());
    assert.ok(note.includes("单日"));
    assert.ok(note.includes(`共 2 天未能核对（${start}、${end}）`));
  }
});

test("list only the earliest three distinct dates and retain reasons from later dates", () => {
  const days = [
    { date: "2026-01-05", profit: "1", items: [] },
    { date: "2026-01-04", profit: "1", items: [item("2")] },
    { date: "2026-01-03", profit: "1", items: [item("2")] },
    { date: "2026-01-02", profit: "1", items: [item("1")] },
    { date: "2026-01-01", profit: null, items: [item("0")] },
  ];
  const { note, report } = attributeThsPeriod(
    [book(days)],
    "2026-01-01",
    "2026-01-05"
  );
  assert.ok(report && !report.daysAgree);
  assert.ok(note.includes("共 4 天未能核对"));
  assert.deepEqual(note.match(/\d{4}-\d{2}-\d{2}/gu), [
    "2026-01-01",
    "2026-01-03",
    "2026-01-04",
  ]);
  assert.ok(note.includes("单日") && note.includes("未返回品种明细"));
  assert.doesNotMatch(note, privateFields);
});

test("aggregate reconciliation catches small differences even when each date rounds to the same cent", () => {
  const a = book([{ ...first, profit: "1", items: [item("1.004")] }]);
  const b = book([{ ...last, profit: "1", items: [item("1.004")] }]);
  const { report } = period(a, b);
  assert.ok(report?.daysAgree);
  assert.equal(report.reconciled, false);
  assert.equal(report.difference?.toString(), "-0.008");
  const rounded = book([{ ...first, profit: "1.004", items: [item("0.996")] }]);
  assert.equal(
    attributeThsPeriod([rounded], start, start).report?.daysAgree,
    false
  );
});

test("a missing amount removes the affected instrument from rankings across all days, preserving known lines", () => {
  for (const value of [null, "1e9999", "1e-9999999999999999999"]) {
    const missing = book([
      { ...last, items: [item(value), item("0.99", "000001", "SH")] },
    ]);
    const { report, note } = period(book([first]), missing);
    assert.ok(report && !report.reconciled);
    assert.equal(report.incomplete, 1);
    assert.deepEqual(
      report.lines.map((r) => r.market),
      ["SH"]
    );
    assert.equal(report.subtotal.toString(), "0.994");
    assert.ok(note.includes("排除"));
  }
  const { report } = period(
    book([{ ...first, items: [item(null)] }]),
    book([last])
  );
  assert.ok(report && !report.reconciled);
  assert.equal(
    report.lines.some((r) => r.market === "SZ" && r.type === "stock"),
    false
  );
});

test("a missing daily date or value leaves that series unknown, never zero", () => {
  const missing = book([first]);
  missing.daily = [];
  const absent = period(missing, book([last]));
  assert.equal(absent.report?.total, null);
  assert.equal(absent.report?.calendarTotal?.toString(), "2");
  assert.equal(absent.report?.difference, null);
  assert.equal(absent.report?.reconciled, false);
  assert.ok(absent.note.includes("账户日盈亏") && absent.note.includes(start));
  assert.ok(absent.note.includes("不能据此确定整个区间的实际盈亏"));
  missing.daily = book([first]).daily;
  const extra = book([last, { date: "2026-01-01", profit: "0", items: [] }]);
  extra.attribution = book([last]).attribution;
  const gap = period(missing, extra);
  assert.equal(gap.report?.calendarTotal, null);
  assert.equal(gap.report?.total?.toString(), "2");
  assert.equal(gap.report?.daysAgree, false);
  assert.equal(gap.days, 3);
  assert.ok(gap.note.includes("日历盈亏") && gap.note.includes("2026-01-01"));
  assert.ok(gap.note.includes("不能据此确定整个区间的实际盈亏"));
  const partial = book([{ ...last, profit: null }]);
  partial.daily = book([last]).daily;
  assert.equal(period(missing, partial).report?.calendarTotal, null);
});

test("a whole day without items preserves known sums and qualifies the ranking even when the account total agrees", () => {
  const missing = { date: "2026-01-01", profit: "0", items: [] };
  const { report, note } = period(book([first]), book([missing, last]));
  assert.ok(report && !report.reconciled && !report.daysAgree);
  assert.equal(report.total?.toString(), "2");
  assert.equal(report.subtotal.toString(), "2");
  assert.equal(report.lines[0]?.profit.toString(), "4.01");
  assert.ok(report.difference?.isZero());
  assert.ok(note.includes("共 1 天未能核对（2026-01-01）"));
  assert.ok(note.includes("未返回品种明细"));
  assert.ok(note.includes("不能据此确定整个区间的实际盈亏"));
});

test("account-only dates remain visible even when that month has no calendar days", () => {
  const next = book([last]);
  next.attribution = book([]).attribution;
  const { report, note, days, lastDay } = period(book([first]), next);
  assert.equal(days, 2);
  assert.equal(lastDay, end);
  assert.ok(report && !report.reconciled);
  assert.equal(report.total?.toString(), "2");
  assert.equal(report.calendarTotal, null);
  assert.equal(report.subtotal.toString(), "1.01");
  assert.equal(report.difference?.toString(), "0.99");
  assert.ok(note.includes(end) && note.includes("日历盈亏"));
  assert.ok(note.includes("不能据此确定整个区间的实际盈亏"));
  const only = attributeThsPeriod([next], end, end);
  assert.equal(only.report?.total?.toString(), "0.99");
  assert.equal(only.report?.lines.length, 0);
  assert.equal(only.report?.difference, null);
  assert.ok(only.note.includes("不按零计算"));
});

test("old imports, empty days and invalid coverage have distinct safe explanations", () => {
  const previous = book([first]);
  const next = book([last]);
  for (const stale of [
    book([{ ...last, items: undefined }]),
    { ...next, attribution: undefined },
  ]) {
    const result = period(previous, stale);
    assert.equal(result.report, null);
    assert.ok(result.note.includes("重新同步"));
  }
  const empty = attributeThsPeriod(
    [book([{ ...first, profit: "0", items: [] }])],
    start,
    start
  );
  assert.equal(empty.report?.reconciled, false);
  assert.equal(empty.report?.difference, null);
  assert.ok(empty.note.includes("未返回"));
  for (const result of [
    period(previous, book([])),
    period(previous, { ...next, profitUnavailable: "outside-period" }),
    period(next, previous),
    period(book([first, first]), next),
    attributeThsPeriod([book([old])], start, start),
    attributeThsPeriod([previous], start, end),
    attributeThsPeriod([previous], end, start),
    attributeThsPeriod([], start, end),
    attributeThsPeriod([previous], "2025-12-32", end),
  ]) {
    assert.equal(result.report, null);
    assert.ok(result.note.length > 0);
  }
});

test("combine only the same account kind and denomination, with an explicit warning for consistently unknown units", () => {
  const previous = book([first]);
  const next = book([last]);
  const unknown = period(book([first], null), book([last], null));
  assert.ok(unknown.report?.reconciled);
  assert.ok(unknown.note.includes("币种未知"));
  assert.ok(period(previous, book([last], "cny")).report?.reconciled);
  for (const patch of [
    { currency: null },
    { currency: "USD" },
    { externalId: "private-other" },
    { kind: "fund" as const },
  ]) {
    const result = period(previous, { ...next, ...patch });
    assert.equal(result.report, null);
    assert.ok(result.note.length > 0);
  }
});

test("only reports fully covered by the query can flag a monthly P&L discrepancy", () => {
  const middle: Day = { date: "2026-01-05", profit: "1", items: [item("1")] };
  const final: Day = { ...middle, date: "2026-02-07" };
  const books = [
    book([first]),
    { ...book([middle]), profit: "2" },
    { ...book([final]), profit: "3" },
  ];
  const range = attributeThsPeriod(books, start, final.date, "2026-02-28");
  assert.deepEqual(
    range.profitIssues?.map((gap) => gap.month),
    ["2026-01"]
  );
  assert.equal(range.report?.reconciled, false);
  assert.equal(range.report?.total?.toString(), "3.01");
  assert.equal(range.report?.subtotal.toString(), "3.01");
  const toDate = attributeThsPeriod(books, start, final.date, final.date);
  assert.deepEqual(
    toDate.profitIssues?.map((gap) => gap.month),
    ["2026-01", "2026-02"]
  );
  assert.doesNotMatch(toDate.note, privateFields);
});

test("compare unrounded daily sums at cents and preserve sub-cent disagreement", () => {
  const days = ["2024-02-01", "2024-02-29"].map((date) => ({
    date,
    profit: "1.002",
    items: [item("1.002")],
  }));
  const monthly = (profit: string | null) =>
    attributeThsPeriod([{ ...book(days), profit }], "2024-02-01", "2024-02-29");
  assert.equal(monthly("2").report?.reconciled, true);
  const crossing = monthly("2.005");
  assert.ok(crossing.profitIssues?.[0]?.detail.includes("差额 0.001"));
  assert.equal(crossing.report?.reconciled, false);
  for (const missing of [null, "1e999", "1e-999", "NaN"]) {
    const incomplete = monthly(missing);
    assert.equal(incomplete.report?.reconciled, false);
    assert.ok(incomplete.profitIssues?.[0]?.detail.includes("缺少有效"));
    assert.equal(incomplete.report?.total?.toString(), "2.004");
  }
});

test("statement evidence can rule out combining unknown units without assigning a currency", () => {
  const a = { ...book([first], null), statementCurrency: "USD" };
  const b = book([last], null);
  for (const other of [
    b,
    { ...b, statementCurrency: "CNY" },
    { ...b, statementCurrency: "private" },
    { ...b, currency: "USD" },
  ]) {
    const result = period(a, other);
    assert.equal(result.report, null);
    assert.ok(result.note.includes("币种"));
  }
  const same = period(a, { ...b, statementCurrency: " usd " });
  assert.ok(same.report?.reconciled);
  assert.ok(same.note.includes("币种未知"));
  assert.equal(
    period({ ...a, currency: "CNY" }, { ...b, currency: "CNY" }).report,
    null
  );
});

test("an empty month identifies the uncovered slice of a complete report without assuming zero earnings", () => {
  const left = period(book([old]), book([last]));
  assert.equal(left.report, null);
  assert.ok(left.note.includes("2025-12-31 没有盈亏记录"), left.note);
  assert.equal(left.days, 1);
  assert.equal(left.lastDay, end);
  const right = period(book([first]), book([outside]));
  assert.equal(right.report, null);
  assert.ok(
    right.note.includes("2026-01-01 至 2026-01-02 没有盈亏记录"),
    right.note
  );
  const leap = attributeThsPeriod(
    [
      book([{ ...first, date: "2024-01-31" }]),
      book([]),
      book([{ ...last, date: "2024-03-01" }]),
    ],
    "2024-01-31",
    "2024-03-01"
  );
  assert.equal(leap.report, null);
  assert.ok(leap.note.includes("2024-02-01 至 2024-02-29"), leap.note);
  const long = attributeThsPeriod(
    [book([first]), ...Array.from({ length: 6 }, () => book([]))],
    start,
    "2026-06-30"
  );
  assert.equal(long.report, null);
  assert.ok(
    long.note.includes("等 6") && !long.note.includes("2026-04"),
    long.note
  );
});
