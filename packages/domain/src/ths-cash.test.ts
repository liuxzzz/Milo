import assert from "node:assert/strict";
import test from "node:test";
import type { ThsHistoryAccount } from "@milo/contracts";
import { analyzeThsCash } from "./ths-cash.js";

type Book = ThsHistoryAccount;
const start = "2025-12-01";
const end = "2025-12-31";
const last = "2026-01-20";
const cash = {
  startAsset: "1000",
  endAsset: "1120",
  moneyIn: "150",
  moneyOut: "50",
  bonus: "7",
  profit: "20",
};
const book: Book = {
  externalId: "manual_id:private",
  name: "private name",
  kind: "stock",
  sourceAsOf: null,
  profit: "20",
  currency: "cny",
  transactions: [],
  cleared: [],
  daily: [],
  cash,
};
const next = {
  ...cash,
  startAsset: "1120",
  endAsset: "1020",
  moneyIn: "0",
  moneyOut: "80",
  profit: "-20",
  bonus: "1",
};
const january: Book = {
  ...book,
  name: "renamed",
  currency: "CNY",
  profit: "-20",
  cash: next,
};
const hidden = /private|manual_id|renamed/u;

function day(date: string, profit: string | null, asset: string | null) {
  return { date, profit, asset, netValue: "9988", netAsset: "9999" };
}

function analyze(books = [book], from = start, to = end, through = to) {
  const copy = structuredClone(books);
  const result = analyzeThsCash(books, from, to, through);
  assert.deepEqual(books, copy);
  assert.doesNotMatch(JSON.stringify(result), hidden);
  return result;
}

test("the provider P&L is authoritative, with dividends listed separately and never added twice", () => {
  for (const source of [
    book,
    { ...book, kind: "fund" as const, cleared: null },
  ]) {
    const result = analyze([source]);
    assert.equal(result.kind, "monthly");
    assert.equal(result.currency, "CNY");
    assert.ok(result.reconciled && result.months[0]?.reconciled);
    assert.ok(result.startAsset?.eq(1000) && result.endAsset?.eq(1120));
    assert.ok(result.change?.eq(120) && result.netIn?.eq(100));
    assert.ok(result.profit?.eq(20) && result.cashProfit?.eq(20));
    assert.ok(result.bonus?.eq(7) && result.unexplained?.isZero());
    assert.deepEqual(result.notes, []);
  }
  const extra = analyze([{ ...book, cash: { ...cash, endAsset: "1127" } }]);
  assert.ok(extra.unexplained?.eq(7));
  assert.equal(extra.reconciled, false);
  const missing = analyze([{ ...book, cash: { ...cash, bonus: null } }]);
  assert.ok(missing.reconciled);
  assert.equal(missing.bonus, null);
});

test("a signed outflow requires exact asset reconciliation and agreement of independent profits", () => {
  const signed = { ...cash, moneyOut: "-50" };
  const valid = analyze([{ ...book, cash: signed }]);
  assert.ok(valid.months[0]?.rawMoneyOut?.eq(-50));
  assert.ok(valid.moneyOut?.eq(50) && valid.netIn?.eq(100));
  assert.ok(valid.reconciled && valid.notes.join("").includes("按流出"));
  for (const bad of [
    { ...book, cash: { ...signed, endAsset: "1220" } },
    { ...book, cash: { ...signed, endAsset: "1120.0001" } },
    { ...book, cash: { ...signed, startAsset: null } },
    { ...book, cash: { ...signed, profit: null } },
    { ...book, cash: { ...signed, profit: "21" } },
    { ...book, cash: signed, profit: null },
  ]) {
    const result = analyze([bad]);
    assert.ok(!result.reconciled && result.notes.join("").includes("方向"));
    assert.ok(result.months[0]?.rawMoneyOut?.eq(-50));
    assert.equal(result.moneyOut, null);
    assert.equal(result.netIn, null);
    assert.equal(result.unexplained, null);
  }
});

test("a contiguous cross-year account can include a final month up to its real cutoff", () => {
  const result = analyze([book, january], start, last);
  assert.equal(result.kind, "monthly");
  assert.deepEqual(
    result.months.map((m) => m.month),
    ["2025-12", "2026-01"]
  );
  assert.ok(result.reconciled);
  assert.ok(result.change?.eq(20));
  assert.ok(result.moneyIn?.eq(150) && result.moneyOut?.eq(130));
  assert.ok(result.netIn?.eq(20) && result.bonus?.eq(8));
  assert.ok(result.profit?.isZero() && result.cashProfit?.isZero());
  const missing = analyze([{ ...book, cash: null }, january], start, last);
  assert.ok(!missing.reconciled && missing.profit?.isZero());
  assert.equal(missing.moneyIn, null);
  assert.equal(missing.cashProfit, null);
  assert.equal(missing.netIn, null);
  assert.equal(missing.bonus, null);
  assert.equal(missing.change, null);
});

test("opposite monthly residuals and opposite P&L discrepancies cannot cancel each other", () => {
  const first = { ...book, cash: { ...cash, endAsset: "1125" } };
  const second = { ...january, cash: { ...next, startAsset: "1125" } };
  const residual = analyze([first, second], start, last);
  assert.ok(residual.unexplained?.isZero());
  assert.ok(!residual.reconciled);
  assert.ok(residual.months[0]?.unexplained?.eq(5));
  assert.ok(residual.months[1]?.unexplained?.eq(-5));
  const conflicting = analyze(
    [
      { ...book, cash: { ...cash, profit: "25" } },
      { ...january, cash: { ...next, profit: "-25" } },
    ],
    start,
    last
  );
  assert.ok(conflicting.profit?.isZero() && conflicting.cashProfit?.isZero());
  assert.ok(conflicting.unexplained?.isZero() && !conflicting.reconciled);
  assert.ok(conflicting.months.every((m) => !m.reconciled));
  assert.ok(conflicting.notes.join("").includes("盈亏不一致"));
});

test("two individually balanced months cannot explain a discontinuity at the boundary", () => {
  const shift = { ...next, startAsset: "1100", endAsset: "1000" };
  const result = analyze([book, { ...january, cash: shift }], start, last);
  assert.ok(result.months.every((m) => m.reconciled));
  assert.ok(!result.reconciled && result.unexplained?.eq(-20));
  assert.ok(
    result.notes.some((n) => n.includes("2025-12") && n.includes("2026-01"))
  );
});

test("unknown currencies stay scoped to a single unverified book, invalid or mixed codes stop aggregation", () => {
  const absent = { ...book, currency: null };
  const result = analyze([absent, { ...january, currency: null }], start, last);
  assert.ok(!result.reconciled && result.unexplained?.isZero());
  assert.equal(result.currency, null);
  assert.ok(result.notes.join("").includes("币种未知"));
  for (const books of [
    [book, { ...january, currency: null }],
    [absent, january],
    [book, { ...january, currency: "HKD" }],
    [book, { ...january, currency: "XYZ" }],
    [
      { ...book, currency: "XXX" },
      { ...january, currency: "XXX" },
    ],
  ]) {
    const blocked = analyze(books, start, last);
    assert.equal(blocked.kind, "unavailable");
    assert.equal(blocked.change, null);
    assert.equal(blocked.profit, null);
  }
});

test("date, coverage, identity, type and duplicate errors prevent unsupported totals", () => {
  const marked = { ...book, daily: [day(end, "1", cash.endAsset)] };
  for (const result of [
    analyze([], start, end),
    analyze([book], start, last),
    analyze([book, book], start, last),
    analyze([book, marked], start, last),
    analyze([book, { ...january, externalId: "changed" }], start, last),
    analyze([book, { ...january, kind: "fund", cleared: null }], start, last),
    analyze([{ ...book, externalId: " " }]),
    analyze([{ ...book, profitUnavailable: "outside-period" }]),
    analyze([{ ...book, daily: [...marked.daily, ...marked.daily] }]),
    analyze([{ ...book, daily: [day("2025-12-32", "1", "1")] }]),
    analyze([marked], start, "2025-12-20"),
    analyze([book], start, end, "2025-12-20"),
    analyze([book], start, end, last),
    analyze([book], end, start),
    analyze([book], "2025-02-29", end),
  ]) {
    assert.equal(result.kind, "unavailable");
    assert.ok(!result.reconciled && result.notes.length);
    assert.equal(result.startAsset, null);
    assert.equal(result.dayProfit, null);
    assert.equal(result.unexplained, null);
    assert.deepEqual(result.months, []);
  }
});

test("malformed, absent or unsafe amounts never default to zero or substitute for account profit", () => {
  for (const value of [
    null,
    "",
    "1_00",
    "NaN",
    "1e61",
    "1e-61",
    "0e-99999",
    "1".repeat(81),
  ]) {
    const missing = analyze([{ ...book, profit: value }]);
    assert.ok(missing.cashProfit?.eq(20) && !missing.reconciled);
    assert.equal(missing.profit, null);
    assert.equal(missing.unexplained, null);
    const transfer = analyze([{ ...book, cash: { ...cash, moneyIn: value } }]);
    assert.equal(transfer.moneyIn, null);
    assert.equal(transfer.netIn, null);
    assert.ok(!transfer.reconciled && transfer.profit?.eq(20));
  }
  assert.equal(
    analyze([{ ...book, cash: { ...cash, moneyIn: "-1" } }]).moneyIn,
    null
  );
});

test("cash math retains sub-cent differences even alongside large balances", () => {
  const large = "9007199254740993.000000000000000001";
  const data = {
    ...cash,
    startAsset: large,
    endAsset: large,
    moneyIn: "1e60",
    moneyOut: "1e60",
    profit: "-1e-60",
  };
  const result = analyze([{ ...book, cash: data, profit: data.profit }]);
  assert.ok(result.netIn?.isZero() && result.change?.isZero());
  assert.ok(result.unexplained?.eq("1e-60") && !result.reconciled);
  const extreme = analyze([
    {
      ...book,
      profit: "1e60",
      cash: {
        ...cash,
        startAsset: "1e-60",
        endAsset: "1e60",
        moneyIn: "0",
        moneyOut: "0",
        profit: "1e60",
      },
    },
  ]);
  assert.ok(extreme.unexplained?.eq("-1e-60") && !extreme.reconciled);
});

test("valid daily assets can fill an absent endpoint but cannot conceal malformed data", () => {
  const daily = [day(end, "20", "1120")];
  const fallback = analyze([
    { ...book, daily, cash: { ...cash, endAsset: null } },
  ]);
  assert.ok(fallback.endAsset?.eq(1120));
  assert.ok(fallback.notes.join("").includes("截止当日"));
  for (const source of [
    { ...book, daily, cash: { ...cash, endAsset: "NaN" } },
    { ...book, daily: [day(end, "20", "1e1000")] },
  ]) {
    const invalid = analyze([source]);
    assert.equal(invalid.endAsset, null);
    assert.ok(!invalid.reconciled);
  }
  const badBonus = analyze([{ ...book, cash: { ...cash, bonus: "NaN" } }]);
  assert.equal(badBonus.bonus, null);
  assert.ok(!badBonus.reconciled && badBonus.unexplained?.isZero());
});

const sparse = {
  ...book,
  daily: [
    day("2025-12-05", "5", "1110"),
    day("2025-12-03", null, "1060"),
    day("2025-12-02", "10", "1040"),
    day(start, "1", "1020"),
    day(end, "4", "1120"),
  ],
};

test("partial dates use only the exact prior close, closing asset and known daily P&L", () => {
  const result = analyze([sparse], "2025-12-02", "2025-12-05", end);
  assert.equal(result.kind, "daily");
  assert.ok(result.startAsset?.eq(1020) && result.endAsset?.eq(1110));
  assert.ok(result.change?.eq(90) && result.dayProfit?.eq(15));
  assert.equal(result.days, 2);
  assert.ok(!result.reconciled);
  for (const field of [
    "moneyIn",
    "moneyOut",
    "netIn",
    "bonus",
    "profit",
    "cashProfit",
    "unexplained",
  ] as const) {
    assert.equal(result[field], null);
  }
  assert.deepEqual(result.months, []);
  const absent = analyze([sparse], "2025-12-05", "2025-12-06", end);
  assert.equal(absent.startAsset, null);
  assert.equal(absent.endAsset, null);
  assert.equal(absent.change, null);
  const noDay = analyze([sparse], "2025-12-03", "2025-12-03", end);
  assert.ok(noDay.change?.eq(20));
  assert.equal(noDay.days, 0);
  assert.equal(noDay.dayProfit, null);
});

test("partial ranges accept only matching monthly edges and suppress conflicting end values", () => {
  const first = analyze([sparse], start, "2025-12-05", end);
  assert.ok(first.startAsset?.eq(1000) && first.change?.eq(110));
  const second = analyze([sparse, january], "2025-12-03", last);
  assert.ok(second.endAsset?.eq(1020) && second.change?.eq(-20));
  assert.ok(second.dayProfit?.eq(9));
  const conflict = { ...book, daily: [day(end, "4", "1120.00001")] };
  for (const from of [start, "2025-12-03"]) {
    const result = analyze([conflict], from, end);
    assert.equal(result.endAsset, null);
    assert.equal(result.change, null);
    assert.ok(!result.reconciled && result.notes.join("").includes("同日"));
  }
});

test("monthly extremes compare unrounded P&L even without transfer totals and never call a flat month a gain or loss", () => {
  function peaks(a: string, b: string) {
    return analyze(
      [
        { ...book, cash: null, profit: a },
        { ...january, cash: null, profit: b },
      ],
      start,
      last
    ).extremes;
  }
  const positive = peaks("1.00001", "1.00002");
  assert.deepEqual(positive?.gain?.months, ["2026-01"]);
  assert.equal(positive?.gain?.profit.toString(), "1.00002");
  assert.equal(positive?.loss, undefined);
  const losses = peaks("-2", "-2.00");
  assert.deepEqual(losses?.loss?.months, ["2025-12", "2026-01"]);
  assert.equal(losses?.gain, undefined);
  assert.deepEqual(peaks("0", "-0"), { gain: undefined, loss: undefined });
  assert.equal(analyze().extremes, undefined);
  assert.equal(
    analyze([book, january], "2025-12-15", last).extremes,
    undefined
  );
  assert.equal(
    analyze(
      [book, january].map((b) => ({ ...b, currency: null })),
      start,
      last
    ).extremes,
    undefined
  );
});
test("one missing or conflicting monthly profit blocks the entire ranking, even when discrepancies cancel", () => {
  for (const first of [
    { ...book, profit: null },
    { ...book, cash: { ...cash, profit: "21" } },
    { ...book, attribution: { total: "21", items: [], days: [] } },
    { ...book, daily: [day(end, null, null)] },
  ]) {
    assert.deepEqual(analyze([first, january], start, last).extremes, {
      blocked: ["2025-12"],
    });
  }
  const pair = analyze(
    [
      { ...book, daily: [day(end, "1020", null)] },
      { ...january, daily: [day(last, "-1020", null)] },
    ],
    start,
    last
  );
  assert.deepEqual(pair.extremes, { blocked: ["2025-12", "2026-01"] });
});

test("conflicting statement units block both monthly cash and partial daily totals", () => {
  const a = {
    ...book,
    currency: null,
    statementCurrency: "USD",
    daily: [day(end, "20", "1120")],
  };
  const b = {
    ...january,
    currency: null,
    statementCurrency: "CNY",
    daily: [day(last, "-20", "1020")],
  };
  for (const from of [start, end]) {
    const result = analyze([a, b], from, last);
    assert.equal(result.kind, "unavailable");
    assert.equal(result.profit, null);
    assert.equal(result.dayProfit, null);
    assert.equal(result.change, null);
    assert.ok(result.notes.join("").includes("币种"));
    const same = analyze([a, { ...b, statementCurrency: "usd" }], from, last);
    assert.equal(same.currency, null);
    assert.equal(same.kind, from === start ? "monthly" : "daily");
  }
});
