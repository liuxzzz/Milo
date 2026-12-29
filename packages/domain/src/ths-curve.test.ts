import assert from "node:assert/strict";
import test from "node:test";
import { reviewCurvesSchema, type ThsHistoryAccount } from "@milo/contracts";
import { accountDrawdownLimit, buildThsCurve } from "./ths-curve.js";

const privateFields = /private-|777777|888888|999999/u;
const nov = "2026-11-30";
const dec = "2026-12-31";
const jan = "2027-01-04";
type Row = [string, string | null];

function book(...rows: Row[]): ThsHistoryAccount {
  return {
    kind: "stock",
    externalId: "private-id",
    name: "private-label",
    sourceAsOf: null,
    currency: "CNY",
    profit: "777777",
    cash: null,
    transactions: [],
    cleared: [],
    daily: rows.map(([date, netValue]) => ({
      date,
      netValue,
      profit: "777777",
      asset: "888888",
      netAsset: "999999",
    })),
  };
}

function linked(
  date: string,
  netValue: string,
  ...rows: Row[]
): ThsHistoryAccount {
  return { ...book(...rows), openingNav: { date, netValue } };
}

function curve(books: ThsHistoryAccount[], start: string, end: string) {
  const original = structuredClone(books);
  const result = buildThsCurve(books, start, end);
  assert.deepEqual(books, original);
  assert.doesNotMatch(result.note, privateFields);
  const { points, drawdown, maxDrawdownPct } = result;
  if (points.length) {
    reviewCurvesSchema.parse([
      {
        start,
        end,
        account: 1,
        kind: "stock",
        currency: "CNY",
        points,
        drawdown,
        maxDrawdownPct,
      },
    ]);
  }
  return result;
}

function refused(books: ThsHistoryAccount[], start: string, end: string) {
  const result = curve(books, start, end);
  assert.deepEqual(result.points, []);
  assert.equal(result.drawdown, null);
  assert.equal(result.maxDrawdownPct, null);
  assert.ok(result.note);
  return result.note;
}

test("clip to the requested dates and retain only the nearest pre-start observation, ahead of the prior close", () => {
  const first = "2026-12-04";
  const start = "2026-12-07";
  const end = "2026-12-09";
  const input = linked(
    nov,
    "75",
    [dec, null],
    [end, "105"],
    ["2026-12-01", "1"],
    [first, "100"],
    [start, "90"]
  );
  const result = curve([input], start, end);
  assert.deepEqual(result.points, [
    { date: first, netValue: "100", returnPct: "0", drawdownPct: "0" },
    { date: start, netValue: "90", returnPct: "-10", drawdownPct: "10" },
    { date: end, netValue: "105", returnPct: "5", drawdownPct: "0" },
  ]);
  assert.equal(result.maxDrawdownPct, "10");
  assert.deepEqual(result.drawdown, {
    peak: first,
    trough: start,
    recovery: end,
  });
  assert.ok(result.note.includes(first));
});

test("a prior closing quote makes a one-day return possible, otherwise start at the first observation", () => {
  const start = "2026-12-01";
  const single = linked(nov, "125", [start, "75"]);
  const result = curve([single], start, start);
  assert.equal(result.points[0]?.date, nov);
  assert.equal(result.points[1]?.returnPct, "-40");
  assert.equal(result.maxDrawdownPct, "40");
  assert.deepEqual(result.drawdown, {
    peak: nov,
    trough: start,
    recovery: null,
  });
  refused([book([start, "75"])], start, start);
  const up = curve([book(["2026-12-03", "100"], [dec, "115"])], start, dec);
  assert.equal(up.points[0]?.date, "2026-12-03");
  assert.equal(up.points[1]?.returnPct, "15");
  assert.equal(up.maxDrawdownPct, "0");
  assert.equal(up.drawdown, null);
  assert.ok(up.note.includes("首条"));
});

test("choose the latest equal peak, the first equally deep trough and the first recovery to that peak", () => {
  const rows: Row[] = [
    "100",
    "120",
    "120",
    "90",
    "90",
    "119",
    "120",
    "160",
    "120",
  ].map((value, i) => [`2026-12-0${i + 1}`, value]);
  const result = curve([book(...rows)], "2026-12-01", dec);
  assert.equal(result.maxDrawdownPct, "25");
  assert.deepEqual(result.drawdown, {
    peak: "2026-12-03",
    trough: "2026-12-04",
    recovery: "2026-12-07",
  });
  assert.equal(result.points.at(-1)?.returnPct, "20");
  assert.equal(result.points.at(-1)?.drawdownPct, "25");
  const deeper = curve([book(...rows, [dec, "80"])], "2026-12-01", dec);
  assert.equal(deeper.maxDrawdownPct, "50");
  assert.deepEqual(deeper.drawdown, {
    peak: "2026-12-08",
    trough: dec,
    recovery: null,
  });
});

test("stitch a rebased month through its shared quote, retain raw index levels and carry scale across a year", () => {
  const first = "2026-11-27";
  const before = book([first, "10"], [nov, "12"]);
  const next = linked(nov, "1", ["2026-12-01", "0.5"], [dec, "1.25"]);
  const last = linked(dec, "1.2500", [jan, "0.625"]);
  const result = curve([last, before, next], first, jan);
  assert.deepEqual(
    result.points.map((p) => [p.netValue, p.returnPct, p.drawdownPct]),
    [
      ["10", "0", "0"],
      ["12", "20", "0"],
      ["0.5", "-40", "50"],
      ["1.25", "50", "0"],
      ["0.625", "-25", "50"],
    ]
  );
  assert.equal(result.maxDrawdownPct, "50");
  assert.deepEqual(result.drawdown, {
    peak: nov,
    trough: "2026-12-01",
    recovery: dec,
  });
  assert.ok(result.note.includes("基准") && result.note.includes("串联"));
});

test("a recurring scale factor recovers exactly and a change below floating-point resolution remains measurable", () => {
  const thirds = curve(
    [
      book([nov, "1"]),
      linked(nov, "3", [dec, "1"]),
      linked(dec, "7", [jan, "21"]),
    ],
    nov,
    jan
  );
  assert.equal(thirds.maxDrawdownPct, `66.${"6".repeat(77)}7`);
  assert.equal(thirds.points.at(-1)?.returnPct, "0");
  assert.deepEqual(thirds.drawdown, { peak: nov, trough: dec, recovery: jan });
  const start = "2026-12-01";
  const tiny = curve(
    [
      book(
        [start, "1e20"],
        ["2026-12-02", "99999999999999999999.99"],
        [dec, "1e20"]
      ),
    ],
    start,
    dec
  );
  assert.equal(tiny.maxDrawdownPct, "1e-20");
  assert.deepEqual(tiny.drawdown, {
    peak: start,
    trough: "2026-12-02",
    recovery: dec,
  });
});

test("empty, missing, stale, duplicate and out-of-month observations never form a partial curve", () => {
  const first = book([nov, "1"]);
  const middle = linked(nov, "1", [dec, "2"]);
  const last = linked(dec, "2", [jan, "3"]);
  for (const records of [
    [],
    [first, last],
    [first, book(), last],
    [first, first, last],
    [first, { ...middle, profitUnavailable: "outside-period" as const }, last],
    [first, linked(nov, "1", [dec, "2"], [dec, "3"]), last],
    [first, linked(nov, "1", [dec, "2"], ["2026-12-32", "2"]), last],
    [first, linked(nov, "1", [dec, "2"], ["2027-01-01", "2"]), last],
  ]) {
    refused(records, nov, jan);
  }
  refused([first], nov, "2026-11-31");
  refused([first], nov, "2026-11-29");
  refused([book(["2026-11-27", "1"], ["2026-11-28", "2"])], nov, nov);
});

test("the later month needs the exact preceding record, even if the endpoint amounts look plausible", () => {
  const before = book(["2026-11-27", "90"], [nov, "100"]);
  for (const next of [
    book([dec, "101"]),
    linked("2026-11-27", "100", [dec, "101"]),
  ]) {
    assert.ok(refused([before, next], nov, dec).includes("参考点"));
  }
  refused([linked("2026-09-30", "1", [nov, "2"])], nov, nov);
  refused([linked(nov, "1", [nov, "2"])], nov, nov);
});

test("missing and unbounded NAVs cannot be replaced by account profit, assets or interpolation", () => {
  for (const bad of [
    null,
    "0",
    "-0.3",
    "NaN",
    "0x10",
    "1e-1000000",
    "1e61",
    "1e-61",
    "9".repeat(81),
  ]) {
    refused(
      [book(["2026-12-01", "10"], ["2026-12-03", bad], [dec, "11"])],
      "2026-12-01",
      dec
    );
    refused([book(["2026-12-01", bad], [dec, "11"])], dec, dec);
    if (bad !== null) {
      refused([book([nov, "10"]), linked(nov, bad, [dec, "11"])], nov, dec);
    }
  }
  refused(
    [
      linked("2026-10-30", "1e-60", [nov, "1e60"]),
      linked(nov, "1e-60", [dec, "1e60"]),
      linked(dec, "1e-60", [jan, "1e60"]),
    ],
    nov,
    jan
  );
});

test("reject a different account, type or denomination across any month, including partial currency evidence", () => {
  const first = book([nov, "1"]);
  const middle = linked(nov, "1", [dec, "2"]);
  const last = linked(dec, "2", [jan, "3"]);
  for (const changes of [
    { externalId: "private-another" },
    { externalId: "" },
    { kind: "fund" as const },
    { currency: "USD" },
    { currency: null },
  ]) {
    refused([first, { ...middle, ...changes }, last], nov, jan);
  }
  const normalized = curve(
    [first, { ...middle, currency: " cny " }, last],
    nov,
    jan
  );
  assert.equal(normalized.points.at(-1)?.returnPct, "200");
  const unknown = curve(
    [first, middle, last].map((b) => ({ ...b, currency: null })),
    nov,
    jan
  );
  assert.deepEqual(unknown.points, normalized.points);
  assert.ok(unknown.note.includes("币种未知"));
});

test("a shared NAV reference cannot bridge different statement currencies", () => {
  const a = { ...book([nov, "100"]), currency: null, statementCurrency: "USD" };
  const b = {
    ...linked(nov, "100", [dec, "85"]),
    currency: null,
    statementCurrency: "CNY",
  };
  assert.ok(refused([a, b], nov, dec).includes("币种"));
  const same = curve([a, { ...b, statementCurrency: "usd" }], nov, dec);
  assert.equal(same.maxDrawdownPct, "15");
  assert.ok(same.note.includes("币种未知"));
});

test("only explicit per-account drawdown caps can be applied to an account curve", () => {
  for (const [text, exact] of [
    ["单账户最大回撤不超过 ０．０１％", "0.01"],
    ["每个账户的最大回撤最多100.00%", "100"],
    ["各账户最大回撤上限为0%。", "0"],
    ["单个账户最大回撤不高于15.20%", "15.2"],
  ] as const) {
    assert.equal(accountDrawdownLimit(text), exact);
  }
  for (const value of [
    undefined,
    "稳健",
    "全组合最大回撤不超过8%",
    "最大回撤不超过8%",
    "单账户最大回撤不超过100.1%",
    "单账户最大回撤不超过0.001%",
    "单账户最大回撤不超过8",
    "单账户最大回撤不超过8%，基金除外",
    "单账户最大回撤不超过-1%",
  ]) {
    assert.equal(accountDrawdownLimit(value), null);
  }
});

test("compare before rounding and withhold risk checks on missing NAV data", () => {
  const start = "2026-12-01";
  const review = (nav: string | null, limit = "8") =>
    buildThsCurve(
      [linked(nov, "100", [start, nav])],
      start,
      dec,
      `单账户最大回撤不超过${limit}%`
    ).abovePersonalLimit;
  assert.equal(review("92"), false);
  assert.equal(review("91.999999999999999999999999"), true);
  assert.equal(review("92.000000000000000001"), false);
  assert.equal(review("101", "0"), false);
  assert.equal(review("99.999999", "0"), true);
  assert.equal(review(null), undefined);
});
