import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { StoredThsMonth, ThsHistoryAccount } from "@milo/contracts";
import { analyzeThsHabits, habitRule } from "./ths-habits.js";
import { analyzeTradeTiming, priceTemplate } from "./ths-trade-timing.js";
import { describeTradingStyle } from "./ths-trading-style.js";

type Row = ThsHistoryAccount["transactions"][number];
const daily = "每日交易不超过2笔";
const monthly = "每月交易不超过3笔";
const both = "同一证券同日不双向交易";
const jan = "2026-01-31";
const feb = "2026-02-28";
const range = { start: "2026-01-01", end: feb, rules: [daily, monthly, both] };

function row(date: string, operation = "买入", symbol = "A"): Row {
  return {
    date: `2026-${date}`,
    symbol,
    operation,
    name: "同名证券",
    quantity: "100",
    amount: "-500",
    price: null,
    fee: null,
    cost: null,
    note: "private-note",
  };
}
function stock(key: string, ...transactions: Row[]): ThsHistoryAccount {
  return {
    kind: "stock",
    externalId: `fund_key:private-${key}`,
    name: "private-name",
    currency: null,
    sourceAsOf: null,
    transactions,
    cleared: [],
    profit: null,
    cash: null,
    daily: [],
  };
}
function month(
  through: string,
  ...accounts: ThsHistoryAccount[]
): StoredThsMonth {
  return {
    month: through.slice(0, 7),
    through,
    accounts,
    revision: randomUUID(),
    importedAt: `${through}T16:00:00.000Z`,
  };
}

function read(
  directory: StoredThsMonth,
  months: StoredThsMonth[],
  options: Parameters<typeof analyzeThsHabits>[2]
) {
  const result = analyzeThsHabits(directory, months, options);
  if (typeof result === "string") {
    assert.fail(result);
  }
  return result;
}

test("only standalone habit rules with an unambiguous integer or exact two-way prohibition can be checked", () => {
  for (const value of [daily, "每天交易不超过 2 笔。"]) {
    assert.deepEqual(habitRule(value), { kind: "day", limit: 2 });
  }
  for (const value of [monthly, "每个月交易不超过３笔"]) {
    assert.deepEqual(habitRule(value), { kind: "month", limit: 3 });
  }
  assert.deepEqual(habitRule(both), { kind: "both" });
  for (const value of [
    "每周交易不超过10笔",
    "每日交易不超过0笔",
    "每日交易不超过2.5笔",
    "每日交易不超过-3笔",
    "每日交易不超过99999999999999999笔",
    "单账户每日交易不超过2笔",
    "每日交易不超过2笔，基金除外",
    "不再要求同一证券同日不双向交易",
    "同一证券同日不双向交易吗",
    "同一账户同日不双向交易",
    `${daily}\n${monthly}`,
    "关注经营现金流",
    "单只持仓上限20%",
    "每月交易不超过三笔",
  ]) {
    assert.equal(habitRule(value), null, value);
  }
});

const first = month(
  jan,
  stock("other", row("01-02", "卖出")),
  stock(
    "main",
    row("01-02", "证券买入成交"),
    row("01-01"),
    row("01-02", "转入"),
    row("01-02", "证券买入成交"),
    row("01-04", "卖出")
  )
);
const last = month(
  feb,
  stock("main", row("02-03", "普通卖出"), row("02-03"), row("02-04")),
  stock("other", row("02-03"))
);

test("reordered accounts retain directory and original row references, identical trades and all current rule numbers", () => {
  const months = [first, last];
  const before = structuredClone(months);
  const result = read(last, months, {
    ...range,
    rules: [
      daily,
      monthly,
      both,
      "每月交易不超过4笔",
      "每天交易不超过1笔",
      "关注毛利率",
      both,
    ],
  });
  assert.deepEqual(months, before);
  assert.equal(result.trades.length, 9);
  assert.equal(result.excluded, 1);
  assert.deepEqual(result.checked, [1, 2, 3, 4, 5, 7]);
  assert.deepEqual(result.skipped, [6]);
  assert.deepEqual(
    result.days.map((group) => [group.key, group.trades.length]),
    [
      ["2026-02-03", 3],
      ["2026-01-02", 3],
      ["2026-02-04", 1],
      ["2026-01-04", 1],
      ["2026-01-01", 1],
    ]
  );
  assert.deepEqual(
    result.days
      .at(1)
      ?.trades.map((t) => [
        t.month,
        t.account,
        t.sourceAccount,
        t.entry,
        t.side,
      ]),
    [
      ["2026-01", 1, 2, 1, "buy"],
      ["2026-01", 1, 2, 4, "buy"],
      ["2026-01", 2, 1, 1, "sell"],
    ]
  );
  assert.deepEqual(
    result.repeated.map((g) => [g.account, g.symbol, g.trades.length]),
    [
      [1, "A", 7],
      [2, "A", 2],
    ]
  );
  assert.deepEqual(
    result.both.map((g) => [g.key, g.account, g.trades.length]),
    [["2026-02-03", 1, 2]]
  );
  assert.deepEqual(
    result.deviations.map((g) => [g.kind, g.key, g.breaches]),
    [
      ["month", "2026-02", [2]],
      ["day", "2026-02-03", [1, 5]],
      ["both", "2026-02-03", [3, 7]],
      ["month", "2026-01", [2, 4]],
      ["day", "2026-01-02", [1, 5]],
    ]
  );
  assert.ok(!result.warnings.join("").includes("private"));
});

test("repetition requires distinct active dates, ranks days before volume and keeps same-name codes separate", () => {
  const data = month(
    jan,
    stock(
      "one",
      row("01-01"),
      row("01-02"),
      row("01-03"),
      ...Array.from({ length: 5 }, () => row("01-03", "卖出", "B")),
      row("01-05", "买入", "B"),
      row("01-02", "买入", "C"),
      row("01-02", "卖出", "C"),
      row("01-02", "卖出", "C"),
      row("01-06", "卖出", "D"),
      row("01-06", "买入", "D")
    )
  );
  const result = read(data, [data], { ...range, end: jan, rules: [] });
  assert.deepEqual(
    result.repeated.map((g) => [g.key, g.trades.length]),
    [
      ["A", 3],
      ["B", 6],
    ]
  );
  assert.deepEqual(
    result.both.map((g) => [g.key, g.symbol]),
    [
      ["2026-01-06", "D"],
      ["2026-01-02", "C"],
    ]
  );
  assert.deepEqual(result.deviations, []);
});

test("fund confirmations count by direction, excluding transfers, canceled orders, dividends and unverified amounts", () => {
  const fund: ThsHistoryAccount = {
    ...stock(
      "fund",
      { ...row("01-05", "基金申购确认"), quantity: null, amount: "100" },
      row("01-05", "赎回"),
      row("01-05", "赎回撤单"),
      row("01-05", "现金分红"),
      row("01-05", "转出"),
      row("01-05", "申购申请")
    ),
    kind: "fund",
    cleared: null,
  };
  const data = month(
    jan,
    fund,
    stock(
      "one",
      row("01-05", "卖出撤单"),
      row("01-05", "申购"),
      row("01-05", "资金划转"),
      { ...row("01-05"), quantity: "0" },
      { ...row("01-05"), quantity: "-5" },
      { ...row("01-05"), quantity: null, amount: null }
    )
  );
  const result = read(data, [data], { ...range, end: jan });
  assert.equal(result.excluded, 10);
  assert.deepEqual(
    result.trades.map((t) => t.side),
    ["buy", "sell"]
  );
  assert.deepEqual(
    result.deviations.map((g) => g.kind),
    ["both"]
  );
  assert.equal(result.both[0]?.account, 1);
  assert.ok(result.warnings.length);
});

test("no symbol or conflicting transaction names, calendar markets and instrument types cannot imply a two-way trade", () => {
  const item = {
    symbol: "A",
    type: "stock",
    market: "SZ",
    name: "简称",
    profit: "0",
  };
  const book = stock("one", row("01-09"), row("01-09", "卖出"), row("01-10"));
  for (const conflict of [
    {
      ...book,
      transactions: book.transactions.map((r) => ({ ...r, symbol: null })),
    },
    {
      ...book,
      transactions: [
        ...book.transactions,
        { ...row("01-12"), name: "另一证券" },
      ],
    },
    {
      ...book,
      attribution: {
        total: null,
        items: [item, { ...item, market: "SH" }],
        days: [],
      },
    },
    {
      ...book,
      attribution: {
        total: null,
        items: [item],
        days: [
          {
            date: "2026-01-09",
            profit: null,
            items: [{ ...item, type: "ETF" }],
          },
        ],
      },
    },
  ]) {
    const data = month(jan, conflict);
    const result = read(data, [data], { ...range, end: jan });
    assert.equal(result.trades.length, conflict.transactions.length);
    assert.deepEqual(result.both, []);
    assert.deepEqual(result.repeated, []);
    assert.deepEqual(result.skipped, [3]);
    assert.ok(result.warnings.length);
    assert.ok(!result.warnings.join("").includes("private"));
  }
});

test("changed directories fail closed globally but a stable selected account can check its own two-way activity", () => {
  const extra = month(jan, ...first.accounts, stock("new"));
  const absent = month(jan, stock("other"));
  const changed = month(jan, stock("other"), {
    ...stock("main"),
    kind: "fund",
    cleared: null,
  });
  const duplicate = month(jan, stock("main"), stock("main"));
  const expectError = (data: StoredThsMonth, account?: number) => {
    const out = analyzeThsHabits(last, [data, last], { ...range, account });
    assert.ok(typeof out === "string" && !out.includes("private"));
  };
  for (const bad of [
    extra,
    absent,
    changed,
    duplicate,
    month(jan, stock("new"), stock("main")),
  ]) {
    expectError(bad);
  }
  for (const bad of [absent, changed, duplicate]) {
    expectError(bad, 1);
  }
  for (const n of [0, 1.5, 3, Number.NaN]) {
    expectError(first, n);
  }
  const result = read(last, [extra, last], { ...range, account: 1 });
  assert.equal(result.trades.length, 7);
  assert.deepEqual(result.checked, [3]);
  assert.deepEqual(result.skipped, [1, 2]);
  assert.deepEqual(
    result.deviations.map((g) => g.kind),
    ["both"]
  );
  assert.ok(result.warnings.some((w) => w.includes("全部账户")));
});

test("partial months can supply evidence of an excess only and empty intervals never imply compliance", () => {
  const options = {
    ...range,
    start: "2026-02-03",
    end: "2026-02-03",
    rules: [monthly, "每月交易不超过2笔", daily],
  };
  const result = read(last, [last], options);
  assert.equal(result.trades.length, 3);
  assert.deepEqual(result.checked, [2, 3]);
  assert.deepEqual(result.skipped, [1]);
  assert.deepEqual(
    result.deviations.map((g) => g.breaches),
    [[3], [2]]
  );
  assert.ok(result.warnings.some((w) => w.includes("整月")));
  const empty = read(last, [last], {
    ...options,
    start: "2026-02-01",
    end: "2026-02-02",
  });
  assert.deepEqual(empty.checked, []);
  assert.deepEqual(empty.deviations, []);
  assert.equal(empty.excluded, 0);
  assert.ok(empty.warnings.length);
});

test("invalid monthly coverage, repeated months and out-of-period source dates cannot inflate counts", () => {
  for (const list of [
    [],
    [first],
    [last],
    [first, first, last],
    [last, first],
    [first, { ...last, through: "2026-02-26" }],
    [month(jan, stock("other"), stock("main", row("02-05"))), last],
  ]) {
    assert.equal(typeof analyzeThsHabits(last, list, range), "string");
  }
  assert.equal(
    typeof analyzeThsHabits(last, [last], { ...range, start: "2026-02-30" }),
    "string"
  );
});

test("style counts direction changes across comparable dates, never stitches across a mixed date or includes fund confirmations", () => {
  const trades = [
    row("01-01"),
    row("01-02"),
    row("01-02"),
    row("01-05", "卖出"),
    row("01-07"),
    row("01-08"),
    row("01-08", "卖出"),
    row("01-09", "卖出"),
    row("01-10", "分红"),
    { ...row("01-11", "买入", ""), note: "—" },
  ];
  const data = month(jan, stock("first", ...trades), {
    ...stock("second", row("01-05", "申购"), row("01-06", "赎回")),
    kind: "fund",
  });
  const a = read(data, [data], { ...range, end: jan });
  const stats = describeTradingStyle(a);
  assert.deepEqual(stats.switches, {
    compared: 3,
    changed: 2,
    buysAfterSells: 1,
    sellsAfterBuys: 1,
    ambiguous: 2,
    medianDays: 2.5,
  });
  assert.equal(stats.repeatedTrades, 10);
  assert.equal(stats.unclassified, 1);
  assert.equal(stats.bothDays, 1);
  assert.equal(stats.activeMonths, 1);
  assert.equal(stats.stocks, 9);
  assert.equal(stats.funds, 2);
  assert.equal(stats.affected, 11);
  assert.equal(a.excluded, 1);
  assert.equal(stats.notes, 10);
  assert.equal(stats.medianDaily, 1);
  const other = month(
    jan,
    stock("first", ...[...trades].reverse()),
    data.accounts[1] ?? stock("other")
  );
  assert.deepEqual(
    describeTradingStyle(read(other, [other], { ...range, end: jan })),
    stats
  );
});
test("a sparse record with a renamed symbol, no trades or a single month cannot supply cross-date direction", () => {
  const a = month(
    jan,
    stock("main", row("01-02"), { ...row("01-03", "卖出"), name: "异名" })
  );
  const b = month(feb, stock("main"));
  const result = describeTradingStyle(read(b, [a, b], range));
  assert.equal(result.unclassified, 2);
  assert.equal(result.repeatedTrades, 0);
  assert.equal(result.switches.medianDays, null);
  const empty = describeTradingStyle(
    read(b, [b], { ...range, start: "2026-02-01" })
  );
  assert.equal(empty.repeatedActivity, null);
  assert.equal(empty.medianDaily, null);
  assert.equal(empty.activeMonths, 0);
});

const tradeDay = "2026-01-07";
const quote = {
  date: tradeDay,
  market: "1",
  symbol: "000101",
  baseDate: "2026-01-05",
  priorDate: "2026-01-06",
  baseClose: "100",
  priorClose: "103",
  adjustment: "前复权",
  currency: "CNY",
  source: "示例",
} as const;
function candidate(key: string, ...operations: string[]) {
  const book = stock(
    key,
    ...operations.map((v) => row("01-07", v, quote.symbol))
  );
  const items = [
    {
      symbol: quote.symbol,
      market: quote.market,
      type: "stock",
      name: "证券",
      profit: "-789",
    },
  ];
  book.attribution = {
    total: "-789",
    items,
    days: [{ date: tradeDay, profit: "-789", items }],
  };
  return book;
}
function timing(data: StoredThsMonth, priorClose = "103") {
  const analysis = read(data, [data], { ...range, end: jan });
  return analyzeTradeTiming(analysis, [data], [{ ...quote, priorClose }]);
}

test("timing uses pre-trade closes, exact inclusive thresholds and side-specific groups", () => {
  const a = candidate("a", "买入", "买入");
  const b = candidate("b", "卖出");
  const mixed = candidate("c", "买入", "卖出");
  const fund: ThsHistoryAccount = {
    ...candidate("d", "申购"),
    kind: "fund",
    cleared: null,
  };
  const current = month(jan, a, b, mixed, fund);
  const original = structuredClone(current);
  const groups = timing(current);
  assert.deepEqual(
    groups.map((g) => [g.account, g.status, g.trades.length]),
    [
      [1, "rise", 2],
      [2, "other", 1],
      [3, "mixed", 2],
    ]
  );
  assert.equal(groups[0]?.unspecifiedCurrency, true);
  assert.deepEqual(
    timing(current, "97").map((g) => [g.account, g.status]),
    [
      [2, "fall"],
      [1, "other"],
      [3, "mixed"],
    ]
  );
  for (const price of ["102.9999999999999999", "97.0000000000000001", "100"]) {
    assert.deepEqual(
      timing(current, price).map((g) => g.status),
      ["other", "other", "mixed"]
    );
  }
  assert.deepEqual(priceTemplate(current), {
    keys: [{ date: tradeDay, symbol: quote.symbol, market: quote.market }],
    skipped: 1,
  });
  assert.deepEqual(current, original);
});
test("timing never substitutes a transaction price, daily P&L, fund or conflicting instrument", () => {
  const foreign = candidate("a", "买入");
  const second = candidate("b", "买入");
  const third = candidate("c", "卖出");
  const fourth = candidate("d", "买入");
  const fifth = candidate("e", "买入");
  const sixth = candidate("f", "买入");
  foreign.currency = "USD";
  second.statementCurrency = "HKD";
  third.attribution = undefined;
  const change = (book: ThsHistoryAccount) => {
    const item = book.attribution?.days[0]?.items?.[0];
    assert.ok(item);
    return item;
  };
  change(fourth).market = "2";
  change(fifth).type = "fund";
  sixth.attribution?.days[0]?.items?.push({ ...change(sixth), market: "2" });
  const current = month(jan, foreign, second, third, fourth, fifth, sixth);
  const groups = timing(current);
  assert.deepEqual(
    groups.map((g) => g.status),
    ["currency", "currency", "identity", "missing", "identity", "identity"]
  );
  assert.ok(groups.every((g) => !(g.quote || g.change)));
  assert.deepEqual(priceTemplate(current), {
    keys: [
      { date: tradeDay, symbol: quote.symbol, market: "1" },
      { date: tradeDay, symbol: quote.symbol, market: "2" },
    ],
    skipped: 3,
  });
});
