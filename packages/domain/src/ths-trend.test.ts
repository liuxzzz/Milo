import assert from "node:assert/strict";
import test from "node:test";
import type { ThsHistoryAccount } from "@milo/contracts";
import { compareThsTrend } from "./ths-trend.js";

type Window = Parameters<typeof compareThsTrend>[0][number];
type Item = NonNullable<ThsHistoryAccount["attribution"]>["items"][number];
const hidden = /private|monthly-only|77777|88888|99999/u;
const first = "2025-12-31";
const middle = "2026-01-31";
const last = "2026-03-01";

function stock(symbol: string, profit: string | null): Item {
  return { symbol, market: "SZ", type: "stock", name: "同名", profit };
}

function book(
  date: string,
  profit: string,
  ...items: Item[]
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
      items: [stock("monthly-only", "77777")],
      days: [{ date, profit, items }],
    },
  };
}

function one(date: string, profit: string, ...items: Item[]): Window {
  return {
    start: date,
    end: date,
    books: [
      book(date, profit, ...(items.length ? items : [stock("A", profit)])),
    ],
  };
}

function trend(...windows: Window[]) {
  const original = structuredClone(windows);
  const result = compareThsTrend(windows);
  assert.deepEqual(windows, original);
  for (const { note } of [result, ...result.periods]) {
    assert.doesNotMatch(note, hidden);
  }
  return result;
}

test("strict signs and consecutive changes can overlap, while zeros, ties and reversals remain distinct", () => {
  function day(date: string, total: string, profits: number[]) {
    return one(
      date,
      total,
      ...profits.map((n, i) => stock(String(i), String(n)))
    );
  }
  const result = trend(
    day(first, "1", [-8, 5, 1, -2, 0, 5]),
    day(middle, "-3", [-6, 4, 1, 0, 0, -2]),
    day("2026-02-01", "8", [-4, 2, 2, 1, 0, 7]),
    day(last, "10", [-2, 1, 4, 2, 0, 5])
  );
  assert.equal(result.note, "");
  assert.equal(result.currency, "CNY");
  assert.ok(result.periods.every((p) => p.report?.reconciled));
  assert.deepEqual(
    result.lines.map((line) => [
      line.symbol,
      line.delta?.toString(),
      line.dragging,
      line.positive,
      line.improving,
      line.declining,
    ]),
    [
      ["0", "6", true, false, true, false],
      ["1", "-4", false, true, false, true],
      ["3", "4", false, false, true, false],
      ["2", "3", false, true, false, false],
      ["4", "0", false, false, false, false],
      ["5", "0", false, false, false, false],
    ]
  );
});

test("a missing or invalid middle amount invalidates only its own series, even across months", () => {
  for (const invalid of [null, "NaN", "0x10", "1e9999", "1e-99999999999999"]) {
    const end = "2026-02-01";
    const result = trend(
      one(first, "-6", stock("A", "-7"), stock("B", "1")),
      {
        start: middle,
        end,
        books: [
          book(middle, "-2", stock("A", "-4"), stock("B", "2")),
          book(
            end,
            "3",
            stock("A", invalid),
            stock("B", "3"),
            stock("C", null)
          ),
        ],
      },
      one(last, "5", stock("A", "-2"), stock("B", "7"))
    );
    const [complete, partial, missing] = result.lines;
    assert.equal(complete?.symbol, "B");
    assert.deepEqual(complete?.values.map(String), ["1", "5", "7"]);
    assert.equal(complete?.delta?.toString(), "6");
    assert.ok(complete?.positive && complete.improving);
    assert.deepEqual(
      partial?.values.map((v) => v?.toString() ?? null),
      ["-7", null, "-2"]
    );
    assert.deepEqual(missing?.values, [null, null, null]);
    for (const line of [partial, missing]) {
      assert.ok(line);
      assert.equal(line.delta, null);
      assert.ok(
        !(line.dragging || line.positive || line.improving || line.declining)
      );
    }
    assert.equal(result.periods[1]?.days, 2);
    assert.ok(result.periods[1]?.note.includes(end));
    assert.ok(result.note.includes("未全部核对"));
    assert.ok(result.note.includes("不补零"));
  }
});

test("identity includes market and type, names follow the latest known label, and ranges exclude gaps", () => {
  const amount = "9007199254740993";
  const start = "2026-01-01";
  const next = "2026-01-20";
  const shared = book(start, amount, stock("A", amount));
  function add(date: string, profit: string, items: Item[]) {
    shared.daily.push({
      date,
      profit,
      asset: null,
      netAsset: null,
      netValue: null,
    });
    shared.attribution?.days.push({ date, profit, items });
  }
  add("2026-01-10", "42", [stock("outside", "42")]);
  add(next, `${amount}.0001`, [
    { ...stock("A", `${amount}.0001`), name: "改名" },
  ]);
  add(middle, `${amount}.0002`, [
    { ...stock("A", `${amount}.0002`), name: null },
    { ...stock("A", "2"), market: "SH" },
    { ...stock("A", "-2"), type: "fund" },
  ]);
  const result = trend(
    ...[start, next, middle].map((date) => ({
      start: date,
      end: date,
      books: [shared],
    }))
  );
  assert.equal(result.lines.length, 3);
  const [main, ...others] = result.lines;
  assert.equal(main?.name, "改名");
  assert.equal(main?.delta?.toString(), "0.0002");
  assert.ok(main?.positive && main.improving);
  for (const line of others) {
    assert.equal(line.symbol, "A");
    assert.equal(line.delta, null);
    assert.deepEqual(line.values.slice(0, 2), [null, null]);
  }
});

test("missing account evidence and reconciliation gaps stay visible without losing known security values", () => {
  const middleBook = book(middle, "42", stock("A", "2"));
  const compare = (data: ThsHistoryAccount) =>
    trend(
      one(first, "1"),
      { start: middle, end: middle, books: [data] },
      one(last, "3")
    );
  const mismatch = compare(middleBook);
  assert.equal(mismatch.periods[1]?.report?.difference?.toString(), "40");
  assert.ok(mismatch.note.includes("未全部核对"));
  const noDaily = compare({ ...middleBook, daily: [] });
  assert.equal(noDaily.periods[1]?.report?.total, null);
  assert.ok(noDaily.note.includes("账户盈亏"));
  for (const result of [mismatch, noDaily]) {
    assert.ok(result.lines[0]?.improving);
    assert.equal(result.lines[0]?.delta?.toString(), "2");
  }
  const legacy = compare({ ...middleBook, attribution: undefined });
  assert.equal(legacy.periods[1]?.report, null);
  assert.ok(legacy.periods[1]?.note.includes("重新同步"));
  assert.equal(legacy.lines[0]?.values[1], null);
  assert.equal(legacy.lines[0]?.delta, null);
  assert.equal(legacy.lines[0]?.improving, false);
});

test("validate all account IDs, types and currencies, including every interior month", () => {
  const end = "2026-02-01";
  const a = book(middle, "1", stock("A", "1"));
  const b = book(end, "2", stock("A", "2"));
  const compare = (...books: ThsHistoryAccount[]) =>
    trend(one(first, "1"), { start: middle, end, books }, one(last, "4"));
  for (const books of [
    [],
    [a, { ...b, externalId: "private-other" }],
    [{ ...a, kind: "fund" as const }, b],
    [a, { ...b, currency: null }],
    [a, { ...b, currency: "USD" }],
  ]) {
    const result = compare(...books);
    assert.deepEqual(result.lines, []);
    assert.equal(result.currency, null);
    assert.ok(result.note.includes("账户") || result.note.includes("币种"));
  }
  assert.equal(compare(a, { ...b, currency: " cny " }).currency, "CNY");
  function all(currency: string | null) {
    return [first, middle, last].map((date, index) => {
      const profit = String(index + 1);
      return {
        start: date,
        end: date,
        books: [{ ...book(date, profit, stock("A", profit)), currency }],
      };
    });
  }
  for (const code of [null, "未知", "--"]) {
    const unknown = trend(...all(code));
    assert.ok(unknown.note.includes("币种均未知"));
    assert.equal(unknown.currency, null);
    assert.ok(unknown.lines[0]?.improving);
  }
  assert.deepEqual(trend(...all("private")).lines, []);
});

test("accept 3 to 12 disjoint inclusive periods in chronological order only", () => {
  const windows = Array.from({ length: 13 }, (_, i) =>
    one(`2026-01-${String(i + 1).padStart(2, "0")}`, String(i))
  );
  const valid = trend(...windows.slice(0, 12));
  assert.equal(valid.periods.length, 12);
  assert.equal(valid.lines[0]?.values.length, 12);
  assert.equal(valid.lines[0]?.delta?.toString(), "11");
  const a = one(first, "1");
  const b = one(middle, "2");
  const c = one(last, "3");
  for (const dates of [
    [],
    [a, b],
    windows,
    [a, c, b],
    [a, b, b],
    [a, { ...b, end: last }, c],
    [a, { ...b, end: first }, c],
    [a, one("2026-02-29", "1"), c],
  ]) {
    const rejected = trend(...dates);
    assert.deepEqual(rejected.periods, []);
    assert.deepEqual(rejected.lines, []);
    assert.ok(rejected.note);
  }
});

test("an intervening statement in another currency prevents an improving trend", () => {
  const windows = [first, middle, last].map((date, index) => {
    const profit = String(index + 1);
    const row = book(date, profit, stock("A", profit));
    return {
      start: date,
      end: date,
      books: [
        {
          ...row,
          currency: null,
          statementCurrency: index === 1 ? "USD" : "CNY",
        },
      ],
    };
  });
  const result = trend(...windows);
  assert.deepEqual(result.lines, []);
  assert.ok(result.note.includes("币种"));
});
