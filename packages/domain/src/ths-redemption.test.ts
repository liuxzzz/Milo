import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type {
  RedemptionTerms,
  StoredThsMonth,
  ThsHistoryAccount,
} from "@milo/contracts";
import { analyzeThsRedemption } from "./ths-redemption.js";

type Row = ThsHistoryAccount["transactions"][number];
type Target = Parameters<typeof analyzeThsRedemption>[1];
const hidden = /private|000123|998877/u;
const terms: RedemptionTerms = {
  startMonth: "2025-12",
  navDate: "2026-01-07",
  nav: "1.2345",
  validFrom: "2026-01-07",
  validThrough: "2026-01-08",
  tiers: [
    { days: 0, rate: "1.5" },
    { days: 7, rate: "0.5" },
    { days: 30, rate: "0" },
  ],
};
const target: Target = { month: "2026-01", account: 1, entry: 1 };
function fill(date: string, quantity: string, operation = "申购"): Row {
  return {
    date,
    quantity,
    operation,
    name: "private-fund",
    symbol: "000123",
    price: null,
    amount: "998877",
    fee: null,
    cost: null,
    note: "private-note",
  };
}
function book(transactions: Row[]): ThsHistoryAccount {
  return {
    externalId: "fund:private-id",
    name: "private-name",
    kind: "fund",
    currency: "CNY",
    profit: null,
    cash: null,
    sourceAsOf: null,
    daily: [],
    cleared: null,
    transactions,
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
    importedAt: `${through}T09:00:00Z`,
  };
}
const first = fill("2025-12-01", "100", "基金申购确认");
const second = fill("2025-12-16", "50", "申购确认");
const earlier = fill("2025-12-20", "70", "赎回");
const third = fill("2026-01-01", "40");
const last = fill("2026-01-08", "-100", "基金赎回确认");
const another = {
  ...book([]),
  externalId: "fund:private-other",
  currency: "USD",
};
const december = month("2025-12-31", another, book([earlier, second, first]));
const january = month(last.date, book([last, third]), another);
const history = [january, december];

function run(
  months = history,
  patch: Partial<RedemptionTerms> = {},
  ref = target
) {
  const input = { ...terms, ...patch };
  const copy = structuredClone({ months, input, ref });
  const result = analyzeThsRedemption(months, ref, input);
  assert.deepEqual({ months, input, ref }, copy);
  assert.doesNotMatch(JSON.stringify(result), hidden);
  return result;
}
function valid(
  months = history,
  patch: Partial<RedemptionTerms> = {},
  ref = target
) {
  const result = run(months, patch, ref);
  if (typeof result === "string") {
    assert.fail(result);
  }
  return result;
}
function reject(
  months = history,
  patch: Partial<RedemptionTerms> = {},
  ref = target
) {
  const result = run(months, patch, ref);
  assert.ok(typeof result === "string" && result.length > 0);
  return result;
}

test("a currency reported outside the directory can disprove but cannot establish RMB", () => {
  const purchaseMonth = (statementCurrency: string) =>
    month(december.through, another, {
      ...book([earlier, second, first]),
      currency: null,
      statementCurrency,
    });
  const sale = month(last.date, { ...book([last, third]), currency: null });
  for (const code of ["usd", "HKD", "unknown"]) {
    assert.ok(reject([sale, purchaseMonth(code)]).includes("人民币"));
  }
  assert.ok(valid([sale, purchaseMonth("cny")]).assumedCurrency);
  assert.ok(reject([january, purchaseMonth("CNY")]).includes("部分月份"));
});

test("a prior redemption consumes the oldest shares across reordered accounts, months and provider rows", () => {
  const result = valid(history, { fee: "0.43", net: "123.02" });
  assert.ok(result.feeMatches && result.netMatches);
  assert.ok(!result.assumedCurrency);
  assert.ok(result.shares.eq(100) && result.remaining.eq(20));
  assert.ok(
    result.gross.eq("123.45") &&
      result.net.eq("123.02") &&
      result.fee.eq("0.43")
  );
  assert.deepEqual(
    result.lots.map((l) => [
      l.month,
      l.account,
      l.entry,
      l.date,
      l.shares.toString(),
      l.days,
      l.rate.toString(),
      l.fee.toFixed(2),
    ]),
    [
      ["2025-12", 2, 3, first.date, "30", 38, "0", "0.00"],
      ["2025-12", 2, 2, second.date, "50", 23, "0.5", "0.31"],
      ["2026-01", 1, 2, third.date, "20", 7, "0.5", "0.12"],
    ]
  );
  const positive = month(
    last.date,
    book([{ ...last, quantity: "+100" }, third])
  );
  assert.deepEqual(valid([december, positive]), valid());
});

test("only user-supplied receipt amounts participate in comparisons", () => {
  const result = valid();
  assert.equal(result.feeMatches, null);
  assert.equal(result.netMatches, null);
  const changed = month(
    last.date,
    book([{ ...last, amount: "-123.02", price: "8", fee: "333" }, third])
  );
  assert.deepEqual(valid([december, changed]), result);
  const mismatch = valid(history, { fee: "0.44", net: "123.01" });
  assert.equal(mismatch.feeMatches, false);
  assert.equal(mismatch.netMatches, false);
  assert.ok(mismatch.fee.eq(result.fee) && mismatch.net.eq(result.net));
  assert.equal(valid(history, { fee: "0.43" }).netMatches, null);
  assert.equal(valid(history, { net: "123.02" }).feeMatches, null);
});

const flat = {
  startMonth: target.month,
  nav: "1",
  tiers: [{ days: 0, rate: "1" }],
};
function single(...transactions: Row[]) {
  return [month(last.date, book(transactions))];
}

test("round each lot fee half up without first rounding its value and round the gross just once", () => {
  const buy = fill("2026-01-01", "0.5");
  const add = fill("2026-01-02", "0.5");
  const close = { ...last, quantity: "1" };
  const split = valid(single(close, add, buy), flat);
  assert.deepEqual(
    split.lots.map((l) => l.fee.toFixed(2)),
    ["0.01", "0.01"]
  );
  assert.ok(split.gross.eq(1) && split.fee.eq("0.02") && split.net.eq("0.98"));
  assert.ok(split.remaining.isZero());
  const small = valid(single({ ...last, quantity: "0.4999" }, buy), flat);
  assert.ok(small.gross.eq("0.50") && small.fee.isZero());
  const gross = valid(single({ ...last, quantity: "1.005" }, third), flat);
  assert.ok(gross.gross.eq("1.01") && gross.net.eq("1.00"));
  const tiny = fill("2026-01-02", "0.005");
  reject(
    single({ ...last, quantity: "0.01" }, tiny, { ...tiny, date: third.date }),
    { ...flat, tiers: [{ days: 0, rate: "100" }] }
  );
});

test("fractional shares survive subtraction above the safe integer range", () => {
  const large = fill("2026-01-01", "9007199254740993.001");
  const redeemed = fill("2026-01-02", "-9007199254740993", "赎回确认");
  const result = valid(
    single({ ...last, quantity: "0.001" }, large, redeemed),
    { ...flat, nav: "1000" }
  );
  assert.ok(result.shares.eq("0.001") && result.gross.eq("1"));
  assert.ok(result.remaining.isZero() && result.net.eq("0.99"));
});

test("earlier full exits retire their batches and reopened lots start new holding periods", () => {
  const previous = fill("2026-01-02", "-40", "基金赎回");
  const reopened = fill("2026-01-03", "120");
  const result = valid(single(last, reopened, previous, third), {
    startMonth: target.month,
    navDate: "2026-01-03",
    validFrom: "2026-01-03",
  });
  assert.equal(result.lots.length, 1);
  const [lot] = result.lots;
  assert.ok(lot);
  assert.equal(lot.entry, 2);
  assert.equal(lot.days, 5);
  assert.ok(lot.rate.eq("1.5") && lot.fee.eq("1.85"));
  assert.ok(result.remaining.eq("20"));
});

test("an empty intervening month needs complete history, and dates count calendar days including leap day", () => {
  const buy = fill("2024-01-31", "100");
  const sell = fill("2024-03-01", "100", "赎回");
  const ref = { ...target, month: "2024-03" };
  const given = {
    startMonth: "2024-01",
    navDate: "2024-02-29",
    validFrom: "2024-02-29",
    validThrough: sell.date,
  };
  const jan = month(buy.date, book([buy]));
  const feb = month("2024-02-29", {
    ...book([]),
    profitUnavailable: "outside-period",
  });
  const mar = month(sell.date, book([sell]));
  const result = valid([jan, feb, mar], given, ref);
  assert.equal(result.lots[0]?.days, 30);
  assert.ok(result.fee.isZero());
  for (const months of [
    [jan, mar],
    [jan, feb, feb, mar],
    [jan, jan, mar],
    [jan, { ...feb, through: "2024-02-28" }, mar],
  ]) {
    reject(months, given, ref);
  }
});

test("the selected confirmation is a hard cutoff and other accounts or instruments cannot add shares", () => {
  const unrelated = {
    ...third,
    symbol: "000222",
    name: "private-other",
    operation: "转换转入",
  };
  const future = fill("2026-01-09", "-800", "赎回");
  const later = month(future.date, book([last, third, future, unrelated]), {
    ...another,
    transactions: [last],
  });
  assert.deepEqual(valid([december, later]), valid());
  reject([
    december,
    month(last.date, book([last, unrelated]), {
      ...another,
      transactions: [third],
    }),
  ]);
  reject([
    december,
    month(last.date, book([last, third, { ...unrelated, name: last.name }])),
  ]);
  reject([
    december,
    month(last.date, book([last, { ...third, name: "private-renamed" }])),
  ]);
  reject([
    december,
    month(last.date, book([last, { ...third, symbol: null }])),
  ]);
});

const fundItem = {
  symbol: "000123",
  name: "简称",
  type: "fund",
  market: "OTC",
  profit: null,
};
const stockItem = { ...fundItem, type: "stock", market: "SZ" };
function attributed(
  transactions: Row[],
  items: (typeof fundItem)[],
  days: NonNullable<ThsHistoryAccount["attribution"]>["days"] = []
): ThsHistoryAccount {
  return { ...book(transactions), attribution: { total: null, items, days } };
}

test("a consistent exchange, non-fund type or unidentified code cannot establish an ordinary OTC redemption", () => {
  const buys = [{ ...third, quantity: "100" }];
  const rows = [last, ...buys];
  for (const item of [
    { ...fundItem, market: "SH", type: "ETF" },
    { ...fundItem, market: "sz" },
    { ...fundItem, market: "场内" },
    { ...fundItem, type: "etf" },
    { ...fundItem, type: "股票" },
  ]) {
    const report = month(last.date, attributed(rows, [item]));
    assert.ok(reject([report], flat).includes("市场或品种"));
    const day = { date: "2026-01-05", items: [item], profit: null };
    const later = month("2026-01-31", attributed(rows, [], [day]));
    assert.ok(reject([later], flat).includes("市场或品种"));
  }
  for (const symbol of ["--", "未知", "N/A"]) {
    reject(single(...rows.map((r) => ({ ...r, symbol }))), flat);
    reject(single(...rows, { ...third, symbol, name: null }), flat);
  }
  const ordinary = { ...fundItem, market: "场外", type: "基金" };
  assert.deepEqual(
    valid([month(last.date, attributed(rows, [ordinary]))], flat),
    valid(single(...rows), flat)
  );
});

test("conflicting markets or instrument types cannot supply same-code FIFO shares", () => {
  const current = month(last.date, attributed([last, third], [fundItem]));
  for (const item of [
    stockItem,
    { ...fundItem, market: "SH" },
    { ...fundItem, type: "ETF" },
  ]) {
    const old = month(
      december.through,
      another,
      attributed([earlier, second, first], [item])
    );
    assert.ok(reject([old, current]).includes("市场或品种"));
  }
  const conflict = attributed(
    [last, third],
    [fundItem],
    [{ date: third.date, profit: null, items: [stockItem] }]
  );
  reject([december, month(last.date, conflict)]);
  reject([december, month(last.date, attributed([last, third], [stockItem]))]);
});

test("missing calendars, abbreviations and evidence outside the selected account or confirmation period do not change the estimate", () => {
  const other = { ...stockItem, symbol: "000222" };
  const old = month(
    december.through,
    { ...attributed([], [stockItem]), externalId: another.externalId },
    attributed([earlier, second, first], [fundItem, other])
  );
  const current = attributed(
    [last, third],
    [fundItem, stockItem],
    [
      { date: third.date, profit: null },
      {
        date: last.date,
        profit: null,
        items: [other, { ...fundItem, type: "基金", market: "otc" }],
      },
      { date: "2026-01-09", profit: null, items: [stockItem] },
    ]
  );
  assert.deepEqual(valid([old, january]), valid());
  assert.deepEqual(valid([old, month("2026-01-09", current)]), valid());
  const unknown = { ...fundItem, market: "未知", type: "N/A" };
  const legacy = month(last.date, attributed([last, third], [unknown]));
  assert.deepEqual(valid([old, legacy]), valid());
});

test("only complete matching fund accounts and unambiguous calendar days can be replayed", () => {
  const sameDay = month(last.date, book([last, { ...third, date: last.date }]));
  assert.ok(reject([december, sameDay]).includes("同日"));
  for (const months of [
    [december, { ...january, through: "2026-01-07" }],
    [december, month(last.date, book([last, third, third]))],
    [month(december.through, another), january],
    [month(december.through, book([first]), book([first])), january],
    [
      month(december.through, { ...book([first]), kind: "stock", cleared: [] }),
      january,
    ],
    [
      december,
      month(last.date, book([last, { ...third, date: "2025-12-31" }])),
    ],
    [
      december,
      month(last.date, book([last, { ...third, date: "2026-01-00" }])),
    ],
    [
      december,
      month(last.date, { ...book([last, third]), kind: "stock", cleared: [] }),
    ],
  ]) {
    reject(months);
  }
  for (const patch of [
    { entry: 0 },
    { entry: 2 },
    { account: 0 },
    { entry: 1.1 },
    { month: "2026-02" },
  ]) {
    reject(history, {}, { ...target, ...patch });
  }
});

test("an earlier overdraft cannot be repaired by later purchases, and special operations never become ordinary subscriptions", () => {
  const tooEarly = fill("2025-12-01", "1", "赎回");
  const buy = { ...first, date: "2025-12-02" };
  const invalid = month(december.through, book([tooEarly, buy]));
  assert.ok(reject([invalid, january]).includes("超过"));
  for (const operation of [
    "定投",
    "买入",
    "红利再投",
    "转换转出",
    "基金申购申请",
    "申购成交",
    "赎回失败",
    "赎回撤单",
    "分红",
  ]) {
    reject([december, month(last.date, book([last, { ...third, operation }]))]);
  }
  for (const quantity of [
    null,
    "0",
    "-0",
    "NaN",
    "1e-61",
    "1e61",
    "0e-99999",
    "1".repeat(81),
  ]) {
    reject([december, month(last.date, book([{ ...last, quantity }, third]))]);
    reject([december, month(last.date, book([last, { ...third, quantity }]))]);
  }
  reject([
    december,
    month(last.date, book([last, { ...third, quantity: "-40" }])),
  ]);
});

test("RMB assumptions are explicit only when every month lacks a currency", () => {
  const unit = (source: StoredThsMonth, currency: string | null) => ({
    ...source,
    accounts: source.accounts.map((a) => ({ ...a, currency })),
  });
  const assumed = valid([unit(december, null), unit(january, null)]);
  assert.ok(assumed.assumedCurrency);
  assert.ok(!valid([unit(december, "cny"), january]).assumedCurrency);
  for (const currency of [null, "HKD", "USD", "XYZ", "XXX"]) {
    reject([unit(december, currency), january]);
    if (currency) {
      reject([unit(december, currency), unit(january, currency)]);
    }
  }
});

test("terms must cover every selected subscription, the NAV date and confirmation", () => {
  for (const patch of [
    { navDate: "2026-01-09", validThrough: "2026-01-09" },
    { navDate: "2025-12-31", validFrom: "2025-12-01" },
    { validFrom: "2026-01-08" },
    { validThrough: terms.navDate },
    { startMonth: "2026-02" },
    { nav: "0" },
    { nav: "1e999" },
    { net: "-1" },
    { fee: "0.001" },
    { tiers: [] },
    { tiers: [{ days: 1, rate: "0" }] },
    {
      tiers: [
        { days: 0, rate: "0" },
        { days: 0, rate: "1" },
      ],
    },
    { tiers: [{ days: 0, rate: "101" }] },
  ]) {
    reject(history, patch);
  }
});
