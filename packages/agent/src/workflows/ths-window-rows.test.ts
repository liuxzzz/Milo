import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type StoredThsMonth,
  type ThsHistoryAccount,
  thsMonthSchema,
} from "@milo/contracts";
import {
  type WindowClosing,
  type WindowSelection,
  type WindowSource,
  type WindowTrade,
  windowRows,
} from "./ths-window-rows.js";

const first = "2025-12-31";
const last = "2026-01-02";
const a = "manual_id:private-a";
const b = "manual_id:private-b";
const f = "cust_id:private-f";
const stock = { symbol: "000101", name: "青山制造" };
const fund = { symbol: "000102", name: "山河精选" };
const equity = { ...stock, market: "SZ", type: "stock", profit: "15" };
const etf = { ...fund, market: "SH", type: "ETF", profit: "-5" };
const hidden = /private|manual_id|cust_id|青山制造|000101/u;
type Trade = WindowTrade["row"];
function trade(date: string, operation = "买入", security = stock): Trade {
  return {
    ...security,
    date,
    operation,
    amount: "10",
    price: "1",
    quantity: "10",
    fee: "0",
    cost: null,
    note: "private-note",
  };
}
function closing(closeDate: string, security = stock): WindowClosing["row"] {
  return {
    ...security,
    openDate: "2024-01-02",
    closeDate,
    profit: "12",
    fee: null,
    buyPrice: null,
    sellPrice: null,
    note: "private-close",
  };
}
function book(
  externalId: string,
  transactions: Trade[],
  cleared: WindowClosing["row"][] = []
): ThsHistoryAccount {
  return {
    externalId,
    name: "private-name",
    kind: externalId === f ? "fund" : "stock",
    currency: "CNY",
    sourceAsOf: null,
    daily: [],
    transactions,
    profit: null,
    cleared: externalId === f ? null : cleared,
    cash: null,
  };
}
function month(
  through: string,
  ...accounts: ThsHistoryAccount[]
): StoredThsMonth {
  return {
    ...thsMonthSchema.parse({ month: through.slice(0, 7), through, accounts }),
    revision: randomUUID(),
    importedAt: `${through}T10:00:00.000Z`,
  };
}
const dec = month(
  first,
  book(b, [trade(first)], [closing(first)]),
  book(
    a,
    [trade("2025-12-29"), trade(first), trade(first)],
    [closing("2025-12-29"), closing(first)]
  )
);
const jan = month(
  "2026-01-31",
  book(
    a,
    [trade("2026-01-03"), trade(last, "卖出")],
    [closing(last), closing("2026-01-04")]
  ),
  book(b, [trade("2026-01-01")])
);
const span: WindowSource = {
  start: first,
  end: last,
  months: [jan, dec],
  side: "period",
};
function window(monthly: StoredThsMonth): WindowSource {
  return {
    start: `${monthly.month}-01`,
    end: monthly.through,
    side: "period",
    months: [monthly],
  };
}
function rows(
  directory: StoredThsMonth,
  sources: WindowSource[],
  selection: WindowSelection = {}
) {
  const input = structuredClone([directory, sources, selection]);
  const result = windowRows(directory, sources, selection);
  assert.deepEqual([directory, sources, selection], input);
  assert.ok(typeof result !== "string", String(result));
  assert.doesNotMatch(result.warnings.join(""), hidden);
  for (const entry of result.trades) {
    assert.equal(entry.month.accounts[entry.sourceAccount - 1], entry.book);
    assert.equal(entry.book.transactions[entry.entry - 1], entry.row);
  }
  for (const entry of result.closings) {
    assert.equal(entry.month.accounts[entry.sourceAccount - 1], entry.book);
    assert.equal(entry.book.cleared?.[entry.entry - 1], entry.row);
  }
  return result;
}
function ids(entries: (WindowTrade | WindowClosing)[]) {
  return entries.map(({ account, sourceAccount, entry, side }) => [
    account,
    sourceAccount,
    entry,
    side,
  ]);
}
test("stable external IDs preserve directory order, duplicate same-day rows and original one-based references", () => {
  const result = rows(jan, [span]);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(ids(result.trades), [
    [1, 1, 2, "period"],
    [2, 2, 1, "period"],
    [1, 2, 2, "period"],
    [1, 2, 3, "period"],
    [2, 1, 1, "period"],
  ]);
  assert.deepEqual(ids(result.closings), [
    [1, 1, 1, "period"],
    [1, 2, 2, "period"],
    [2, 1, 1, "period"],
  ]);
  const selected = rows(jan, [span], { account: 1, operation: "卖出" });
  assert.deepEqual(ids(selected.trades), [[1, 1, 2, "period"]]);
  assert.deepEqual(ids(selected.closings), [
    [1, 1, 1, "period"],
    [1, 2, 2, "period"],
  ]);
});

test("two windows in the same month retain their own side and omit intervening dates and other months", () => {
  const data = month(
    "2026-01-31",
    book(
      a,
      [trade(last), trade("2026-01-03"), trade("2026-01-04")],
      [closing(last), closing("2026-01-03"), closing("2026-01-04")]
    )
  );
  const sources: WindowSource[] = [
    { start: last, end: last, side: "earlier", months: [data, dec] },
    {
      start: "2026-01-04",
      end: "2026-01-04",
      side: "later",
      months: [data, dec],
    },
  ];
  const result = rows(data, sources);
  for (const entries of [result.trades, result.closings]) {
    assert.deepEqual(ids(entries), [
      [1, 1, 3, "later"],
      [1, 1, 1, "earlier"],
    ]);
  }
  const split = rows(
    jan,
    [
      { ...span, start: first, end: first, side: "earlier" },
      { ...span, start: last, end: last, side: "later" },
    ],
    { account: 1 }
  );
  assert.deepEqual(ids(split.trades), [
    [1, 1, 2, "later"],
    [1, 2, 2, "earlier"],
    [1, 2, 3, "earlier"],
  ]);
});

test("cash transfers stay out and explicit trading filters select only ordinary executions", () => {
  const data = month(
    last,
    book(a, [
      trade(last, "证券买入成交"),
      trade(last, "普通卖出"),
      trade(last, "卖出撤单"),
      trade(last, "融资买入"),
      trade(last, "现金分红"),
      trade(last, "资金转入"),
      trade(last, "证券转银行"),
      trade(last, "银证转账"),
      { ...trade(last, "其他"), symbol: null, name: null },
    ]),
    book(f, [trade(last, "基金申购确认", fund), trade(last, "赎回", fund)])
  );
  const operations = (operation?: WindowSelection["operation"]) =>
    rows(data, [window(data)], { operation }).trades.map(
      (r) => r.row.operation
    );
  assert.deepEqual(operations(), [
    "证券买入成交",
    "普通卖出",
    "卖出撤单",
    "融资买入",
    "现金分红",
    "基金申购确认",
    "赎回",
  ]);
  assert.deepEqual(operations("买卖"), [
    "证券买入成交",
    "普通卖出",
    "基金申购确认",
    "赎回",
  ]);
  assert.deepEqual(operations("买入"), ["证券买入成交"]);
  assert.deepEqual(operations("卖出"), ["普通卖出"]);
  assert.deepEqual(operations("申购"), ["基金申购确认"]);
  assert.deepEqual(operations("赎回"), ["赎回"]);
});

test("unattributed stock purchases warn about coverage without renumbering an existing window", () => {
  const unknown = { ...trade(last), name: null, symbol: null };
  const transfer = { ...unknown, operation: "银证转入", quantity: "0" };
  const data = month(last, book(a, [unknown, trade(last, "卖出"), transfer]));
  const visible = rows(data, [window(data)]);
  assert.deepEqual(
    visible.trades.map((t) => t.entry),
    [2]
  );
  assert.ok(visible.warnings.some((w) => w.includes("缺少代码")));
  assert.deepEqual(
    rows(data, [window(data)], { operation: "卖出" }).warnings,
    []
  );
});

test("stock accounts can contain funds, and an account filter is independent from a security type filter", () => {
  const mixed = {
    ...book(
      a,
      [trade(last), trade(last, "买入", fund)],
      [closing(last), closing(last, fund)]
    ),
    attribution: { total: null, days: [], items: [equity, etf] },
  };
  const data = month(last, mixed, book(f, [trade(last, "申购", fund)]));
  const ask = (selection: WindowSelection) =>
    rows(data, [window(data)], selection);
  assert.equal(ask({ asset: "stock" }).trades.length, 2);
  assert.equal(ask({ instrument: "fund" }).trades.length, 2);
  const result = ask({
    asset: "stock",
    instrument: "fund",
    market: "SH",
    symbol: fund.symbol,
  });
  assert.deepEqual(ids(result.trades), [[1, 1, 2, "period"]]);
  assert.deepEqual(ids(result.closings), [[1, 1, 2, "period"]]);
  assert.equal(ask({ asset: "fund", instrument: "stock" }).trades.length, 0);
  const missing = rows(jan, [span], { instrument: "stock" });
  assert.equal(missing.trades.length, 0);
  assert.ok(missing.warnings.join("").includes("品种"));
});

test("ambiguous codes cannot be assigned to a preferred instrument without unique evidence", () => {
  const conflict = { ...equity, market: "HK" };
  const data = month(last, {
    ...book(a, [trade(last)], [closing(last)]),
    attribution: {
      total: null,
      items: [equity, conflict],
      days: [{ date: last, profit: null, items: [equity, conflict] }],
    },
  });
  const ask = rows(data, [window(data)], {
    market: "SZ",
    symbol: stock.symbol,
  });
  assert.deepEqual(ask.trades, []);
  assert.deepEqual(ask.closings, []);
  assert.ok(ask.warnings.join("").includes("市场"));
  const disagreement = month(last, {
    ...book(a, [trade(last)]),
    attribution: {
      total: null,
      items: [conflict],
      days: [{ date: last, profit: null, items: [equity] }],
    },
  });
  const unsure = rows(disagreement, [window(disagreement)], { market: "SZ" });
  assert.equal(unsure.trades.length, 0);
  assert.ok(unsure.warnings.join("").includes("市场"));
  const other = month(
    last,
    {
      ...book(a, []),
      attribution: {
        total: null,
        items: [equity],
        days: [{ date: last, profit: null, items: [equity] }],
      },
    },
    {
      ...book(b, [trade(last)]),
      attribution: { total: null, items: [conflict], days: [] },
    }
  );
  const result = windowRows(other, [window(other)], { symbol: stock.symbol });
  assert.equal(typeof result, "string");
  assert.doesNotMatch(String(result), hidden);
  assert.equal(
    rows(other, [window(other)], { account: 2, symbol: stock.symbol }).trades
      .length,
    1
  );
});

test("report missing accounts and currency changes without exposing names, IDs or sensitive raw fields", () => {
  const previous = month(first, {
    ...book(a, [trade(first)]),
    currency: "USD",
  });
  const current = month(last, book(a, [trade(last)]), {
    ...book(b, [trade(last)]),
    currency: null,
  });
  const { trades, warnings } = rows(current, [
    { ...span, months: [previous, current] },
  ]);
  assert.equal(trades.length, 3);
  for (const text of ["缺少所选账户", "币种未知", "币种不一致"]) {
    assert.ok(warnings.join("").includes(text));
  }
  const incomplete = rows(current, [{ ...span, months: [current] }]);
  assert.ok(incomplete.warnings.join("").includes("完整月报"));
  for (const problem of [
    windowRows(jan, [], {}),
    windowRows(jan, [span], { symbol: "  " }),
    windowRows(jan, [span], { market: "" }),
    windowRows(
      jan,
      [window({ ...jan, accounts: [...jan.accounts, ...jan.accounts] })],
      {}
    ),
    windowRows(jan, [span], { account: 0 }),
    windowRows(jan, [span], { account: 8 }),
    windowRows(jan, [span], { account: 1, asset: "fund" }),
    windowRows(jan, [{ ...span, end: "2026-02-30" }], {}),
    windowRows(
      jan,
      [{ ...span, months: [dec, jan, { ...jan, revision: randomUUID() }] }],
      {}
    ),
  ]) {
    assert.equal(typeof problem, "string");
    assert.doesNotMatch(String(problem), hidden);
  }
});

test("a conflict in statement labels warns without suppressing raw rows or supplying directory currency", () => {
  const previous = month(first, {
    ...book(a, [trade(first)]),
    currency: null,
    statementCurrency: "USD",
  });
  const current = month(last, {
    ...book(a, [trade(last)]),
    currency: null,
    statementCurrency: "CNY",
  });
  const result = rows(current, [{ ...span, months: [previous, current] }]);
  assert.equal(result.trades.length, 2);
  assert.ok(result.warnings.join("").includes("不可合并"));
  assert.ok(result.warnings.join("").includes("币种未知"));
});
