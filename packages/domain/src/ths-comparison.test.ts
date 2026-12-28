import assert from "node:assert/strict";
import test from "node:test";
import type { ThsHistoryAccount } from "@milo/contracts";
import { compareThsPeriods } from "./ths-comparison.js";

type Window = Parameters<typeof compareThsPeriods>[0];
type Calendar = NonNullable<ThsHistoryAccount["attribution"]>;
type Item = Calendar["items"][number];
const first = "2025-12-31";
const last = "2026-01-02";
const hidden = /private|000101|77777|88888|99999/u;
function stock(profit: string | null, symbol = "000101"): Item {
  return { symbol, market: "SZ", type: "stock", name: "同名", profit };
}
function book(
  date: string,
  profit: string | null,
  items: Item[]
): ThsHistoryAccount {
  return {
    externalId: "private-id",
    name: "private-name",
    kind: "stock",
    currency: "CNY",
    sourceAsOf: null,
    transactions: [],
    cleared: [],
    profit: "99999",
    cash: null,
    daily: [{ date, profit, asset: null, netAsset: null, netValue: null }],
    attribution: {
      total: "88888",
      items: [stock("77777", "monthly-only")],
      days: [{ date, profit, items }],
    },
  };
}
function one(date: string, value: string | null, ...items: Item[]): Window {
  return { start: date, end: date, books: [book(date, value, items)] };
}
function compare(a: Window, b: Window) {
  const original = structuredClone([a, b]);
  const result = compareThsPeriods(a, b);
  assert.deepEqual([a, b], original);
  for (const { note } of [result, result.earlier, result.later]) {
    assert.doesNotMatch(note, hidden);
  }
  return result;
}

test("two independently reconciled periods prioritize genuine sign reversals before larger changes", () => {
  const earlier = one(
    first,
    "6",
    stock("3"),
    stock("-4", "000102"),
    stock("7", "000103"),
    stock("0", "000104"),
    stock("-2", "000105"),
    stock("2", "000106")
  );
  const later = one(
    last,
    "101",
    stock("-2"),
    stock("2", "000102"),
    stock("100", "000103"),
    stock("-1", "000104"),
    stock("0", "000105"),
    stock("2", "000106")
  );
  const result = compare(earlier, later);
  assert.ok(
    result.earlier.report?.reconciled && result.later.report?.reconciled
  );
  assert.equal(result.currency, "CNY");
  assert.equal(result.delta?.toString(), "95");
  assert.equal(result.note, "");
  assert.deepEqual(
    result.lines.map((r) => [r.symbol, r.delta?.toString(), r.change]),
    [
      ["000102", "6", "lossToGain"],
      ["000101", "-5", "gainToLoss"],
      ["000103", "93", "improved"],
      ["000105", "2", "improved"],
      ["000104", "-1", "declined"],
      ["000106", "0", "flat"],
    ]
  );
});

test("align by market, type and code across the year boundary, independent of label and monthly totals", () => {
  const prior = book(first, "1", [stock("1")]);
  const middle = book("2026-01-01", "2", [stock("2")]);
  const next = book(last, "5", [
    { ...stock("-5"), name: "更新名称" },
    { ...stock("6"), market: "SH" },
    { ...stock("4"), type: "fund" },
  ]);
  const result = compare(
    { books: [prior, middle], start: first, end: "2026-01-01" },
    { books: [next], start: last, end: last }
  );
  assert.equal(result.earlier.days, 2);
  assert.equal(result.delta?.toString(), "2");
  assert.equal(result.lines.length, 3);
  const [main, ...others] = result.lines;
  assert.equal(main?.name, "更新名称");
  assert.equal(main?.before?.toString(), "3");
  assert.equal(main?.after?.toString(), "-5");
  assert.equal(main?.delta?.toString(), "-8");
  assert.equal(main?.change, "gainToLoss");
  for (const row of others) {
    assert.equal(row.before, null);
    assert.equal(row.delta, null);
    assert.equal(row.change, "unknown");
  }
  assert.ok(result.note.includes("不补零"));
});

test("missing or malformed amounts never turn a partial security total into a sign change", () => {
  for (const invalid of [
    null,
    "bad",
    "NaN",
    "1e9999",
    "1e-99999999999999",
    "0x10",
  ]) {
    const firstDay = book(first, "5", [stock("5")]);
    const badDay = book("2026-01-01", "8", [
      stock(invalid),
      stock(null, "unavailable"),
      stock("8", "known"),
    ]);
    const result = compare(
      { start: first, end: "2026-01-01", books: [firstDay, badDay] },
      one(
        last,
        "-4",
        stock("-2"),
        stock(null, "unavailable"),
        stock("-2", "known")
      )
    );
    assert.equal(result.delta?.toString(), "-17");
    assert.ok(result.note.includes("未全部核对"));
    assert.ok(result.earlier.note.includes("2026-01-01"));
    assert.ok(result.later.note.includes(last));
    const [known, missing, absent] = result.lines;
    assert.equal(known?.symbol, "known");
    assert.equal(known?.delta?.toString(), "-10");
    assert.equal(known?.change, "gainToLoss");
    assert.equal(missing?.before, null);
    assert.equal(missing?.after?.toString(), "-2");
    assert.equal(absent?.before, null);
    assert.equal(absent?.after, null);
    for (const row of [missing, absent]) {
      assert.equal(row?.change, "unknown");
      assert.equal(row?.delta, null);
    }
  }
});

test("known daily instruments can be compared without inferring a missing account total", () => {
  const prior = book(first, "9", [stock("9")]);
  const later = one(last, "-3", stock("-3"));
  for (const daily of [
    [],
    prior.daily.map((row) => ({ ...row, profit: null })),
    prior.daily.map((row) => ({ ...row, profit: "invalid" })),
  ]) {
    const result = compare(
      { start: first, end: first, books: [{ ...prior, daily }] },
      later
    );
    assert.equal(result.delta, null);
    assert.ok(result.note.includes("账户盈亏"));
    assert.equal(result.lines[0]?.delta?.toString(), "-12");
    assert.equal(result.lines[0]?.change, "gainToLoss");
    assert.ok(result.earlier.note.includes(first));
  }
  const unbalanced = compare(one(first, "100", stock("9")), later);
  assert.equal(unbalanced.delta?.toString(), "-103");
  assert.equal(unbalanced.lines[0]?.delta?.toString(), "-12");
  assert.ok(unbalanced.note.includes("未全部核对"));
  assert.ok(!unbalanced.earlier.report?.reconciled);
});

test("missing days, unsupported legacy data and an absent account never imply zero", () => {
  const prior = one(first, "-5", stock("-5"));
  const later = book(last, "7", [stock("7")]);
  const legacy = {
    items: [stock("88888")],
    total: "7",
    days: [{ date: last, profit: "7" }],
  };
  for (const patch of [
    { daily: [], attribution: { ...legacy, days: [] } },
    { attribution: undefined },
    { attribution: legacy },
  ]) {
    const result = compare(prior, {
      start: last,
      end: last,
      books: [{ ...later, ...patch }],
    });
    assert.equal(result.later.report, null);
    assert.ok(result.later.note.length > 0);
    assert.equal(result.delta, null);
    assert.equal(result.lines.length, 1);
    assert.equal(result.lines[0]?.before?.toString(), "-5");
    assert.equal(result.lines[0]?.after, null);
    assert.equal(result.lines[0]?.change, "unknown");
  }
  const missing = compare(prior, { start: last, end: last, books: [] });
  assert.equal(missing.delta, null);
  assert.deepEqual(missing.lines, []);
  assert.ok(missing.note.includes("账户"));
});

test("verify the entire account and currency history before comparing any pair of values", () => {
  const prior = book(first, "1", [stock("1")]);
  const mid = book("2026-01-01", "2", [stock("2")]);
  const later = book(last, "5", [stock("5")]);
  const a = { start: first, end: "2026-01-01", books: [prior, mid] };
  const b = { start: last, end: last, books: [later] };
  for (const patch of [
    { externalId: "private-other" },
    { kind: "fund" as const },
    { currency: "USD" },
    { currency: null },
  ]) {
    for (const result of [
      compare(a, { ...b, books: [{ ...later, ...patch }] }),
      compare({ ...a, books: [prior, { ...mid, ...patch }] }, b),
    ]) {
      assert.deepEqual(result.lines, []);
      assert.equal(result.delta, null);
      assert.ok(result.note.includes("无法比较"));
    }
  }
  const normalized = compare(a, {
    ...b,
    books: [{ ...later, currency: " cny " }],
  });
  assert.equal(normalized.currency, "CNY");
  assert.equal(normalized.delta?.toString(), "2");
  const unspecified = compare(
    {
      ...a,
      books: [
        { ...prior, currency: null },
        { ...mid, currency: "未知" },
      ],
    },
    { ...b, books: [{ ...later, currency: "--" }] }
  );
  assert.equal(unspecified.currency, null);
  assert.equal(unspecified.delta?.toString(), "2");
  assert.ok(unspecified.note.includes("币种均未知"));
  const invalid = compare(
    { ...a, books: a.books.map((row) => ({ ...row, currency: "private" })) },
    { ...b, books: [{ ...later, currency: "private" }] }
  );
  assert.deepEqual(invalid.lines, []);
  assert.equal(invalid.delta, null);
});

test("round only for presentation and never include out-of-range rows in the comparison", () => {
  const large = "9007199254740993";
  const later = book(last, `${large}.0001`, [
    { ...stock(`${large}.0001`), name: null },
    stock(null, "missing"),
  ]);
  later.attribution?.days.push({
    date: "2026-01-03",
    profit: "-100",
    items: [stock("-100", "outside")],
  });
  const result = compare(one(first, large, stock(large)), {
    start: last,
    end: last,
    books: [later],
  });
  assert.equal(result.delta?.toString(), "0.0001");
  assert.equal(result.lines[0]?.delta?.toString(), "0.0001");
  assert.equal(result.lines[0]?.change, "improved");
  assert.equal(result.lines[0]?.name, "同名");
  assert.ok(!result.lines.some((row) => row.symbol === "outside"));
});

test("individually reconciled windows cannot establish a change across conflicting statement currencies", () => {
  const prior = {
    ...book(first, "-10", [stock("-10")]),
    currency: null,
    statementCurrency: "USD",
  };
  const later = {
    ...book(last, "-5", [stock("-5")]),
    currency: null,
    statementCurrency: "CNY",
  };
  const result = compare(
    { start: first, end: first, books: [prior] },
    { start: last, end: last, books: [later] }
  );
  assert.ok(
    result.earlier.report?.reconciled && result.later.report?.reconciled
  );
  assert.equal(result.delta, null);
  assert.deepEqual(result.lines, []);
  assert.ok(result.note.includes("币种"));
});
