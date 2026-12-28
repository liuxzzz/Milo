import assert from "node:assert/strict";
import test from "node:test";
import { LedgerSourceError, type LedgerSourceReason } from "./ledger-source.js";
import { readThsMonth } from "./ths-history.js";

const now = new Date("2026-11-16T16:01:00Z");
const month = "2026-11";
const startDate = "2026-11-01";
const through = "2026-11-17";
const other = "private-fixture-id";
const stock = { manual_id: [{ id: "S", name: "模拟证券账户" }] };
const fund = { cust_id: [{ id: "F", name: "模拟基金账户" }] };
const merged = { ...fund, fund_id: [{ id: "F", name: "基金原别名" }] };
const trade = {
  manualId: "S",
  entryDate: "20261117",
  stockCode: "000001",
  opName: "买入",
  entryPrice: "10.50",
  entryCount: "100",
  entryMoney: "-1,051.00",
  feeTotal: "1.00",
};
const page = {
  manualId: "S",
  startDate: "20261101",
  endDate: through,
  count: "100",
  maxPage: "2",
};
const first = {
  ...page,
  page: "1",
  list: Array.from({ length: 100 }, () => ({ ...trade })),
};
const second = { ...page, page: "2", list: [trade] };
const confirmation = {
  custId: "F",
  fundCode: "009999",
  fundName: "合成基金",
  confirmDate: "20261117",
  transCount: "-1000.125",
  transAmount: "1,234.5000",
  opName: "赎回",
};
const statement = { monthList: month, custId: "F", data: [confirmation] };
const closure = {
  manualId: "S",
  stockCode: "000002",
  openDate: "20261015",
  closeDate: "20261112",
  totalProfit: "-123.45",
  fee: "2.50",
  ocCount: "1",
};
const cleared = {
  manualId: "S",
  openDate: startDate,
  closeDate: "20261117",
  list: [closure],
};

interface Inputs {
  accounts?: unknown;
  clearings?: unknown;
  confirmations?: unknown;
  lastPage?: unknown;
}
function read({
  accounts = stock,
  clearings = cleared,
  confirmations = statement,
  lastPage = second,
}: Inputs) {
  let pageNumber = 0;
  return readThsMonth(month, now, (tool, args) => {
    switch (tool) {
      case "promptAccountSelection":
        return Promise.resolve(accounts);
      case "queryMoneyHistory":
        pageNumber += 1;
        assert.ok(pageNumber <= 2);
        assert.deepEqual(args, {
          page: String(pageNumber),
          count: "100",
          startDate,
          endDate: through,
          manualId: "S",
          fundKey: "",
          rzrqFundKey: "",
        });
        return Promise.resolve(args.page === "1" ? first : lastPage);
      case "queryFundSummaryHistory":
        assert.deepEqual(args, { monthList: month, custId: "F", fundId: "" });
        return Promise.resolve(confirmations);
      case "queryClearedPosition":
        assert.equal(args.openDate, startDate);
        assert.equal(args.closeDate, through);
        return Promise.resolve(clearings);
      case "queryAssetChangeSummary":
        return Promise.resolve({ stock: null, fund: null });
      case "queryPnlSummary":
        return Promise.resolve({ totalProfitLoss: null, netValueTrend: [] });
      case "queryDayCalendarSummary":
        assert.equal(args.endDate, "2026-11-30");
        return Promise.resolve({
          profit_map: { profit_loss: null },
          profit_loss_list: [],
          profit_loss_code: [],
        });
      default:
        return assert.fail("unexpected daily detail read");
    }
  });
}

function reject(input: Inputs, reason?: LedgerSourceReason) {
  return assert.rejects(
    read(input),
    (error: unknown) =>
      error instanceof LedgerSourceError &&
      (!reason || error.reason === reason) &&
      error.message.includes("不完整") &&
      !error.message.includes(other)
  );
}

test("fund confirmations preserve currency counterevidence without filling an unknown directory currency", async () => {
  const inputs = [
    { ...statement, currency: "USD" },
    { ...statement, data: [{ ...confirmation, currencyCode: "usd" }] },
  ];
  const results = await Promise.all(
    inputs.map((confirmations) => read({ accounts: fund, confirmations }))
  );
  for (const { accounts } of results) {
    assert.equal(accounts[0]?.currency, null);
    assert.equal(accounts[0]?.statementCurrency, "USD");
  }
  const original = await read({ accounts: fund });
  assert.equal(original.accounts[0]?.statementCurrency, undefined);
  const known = await read({
    accounts: { cust_id: [{ ...fund.cust_id[0], currency: "CNY" }] },
    confirmations: { ...statement, currencyCode: "cny" },
  });
  assert.equal(known.accounts[0]?.currency, "CNY");
  assert.equal(known.accounts[0]?.statementCurrency, undefined);
  await reject(
    {
      accounts: fund,
      confirmations: { ...statement, currencyCode: "a".repeat(257) },
    },
    "invalid_data"
  );
});

test("a contradictory stock page is distinct from malformed metadata and a partial response", async () => {
  const cases = [
    [{ page: "1" }, "pagination"],
    [{ maxPage: "3", list: first.list }, "pagination"],
    [{ list: [] }, "pagination"],
    [{ count: "5" }, "pagination"],
    [{ maxPage: "02" }, "invalid_data"],
    [{ count: 100 }, "invalid_data"],
    [{ list: null }, "invalid_data"],
    [{ truncated: true }, "incomplete"],
    [{ endDate: "20261116" }, "period_mismatch"],
    [{ endDate: "20261131" }, "invalid_data"],
    [{ list: [{ ...trade, entryDate: "20261118" }] }, "period_mismatch"],
  ] as const;
  await Promise.all(
    cases.map(([patch, reason]) =>
      reject({ lastPage: { ...second, ...patch } }, reason)
    )
  );
});

test("the monthly cutoff preserves all 101 identical fills and a prior-month opening on a different stock", async () => {
  const result = await read({});
  assert.equal(result.through, through);
  const [book] = result.accounts;
  assert.ok(book);
  assert.equal(book.externalId, "manual_id:S");
  assert.equal(book.transactions.length, 101);
  assert.equal(book.transactions[0]?.date, through);
  assert.equal(book.transactions[0]?.amount, "-1051.00");
  assert.deepEqual(book.transactions[99], book.transactions[100]);
  assert.equal(book.cleared?.[0]?.openDate, "2026-10-15");
  assert.equal(book.cleared?.[0]?.closeDate, "2026-11-12");
});

test("a missing or incomplete second page and a different account on that page or its row abort the entire month", async () => {
  await Promise.all(
    [
      null,
      { ...second, complete: false },
      { ...second, manualId: other },
      { ...second, list: [{ ...trade, manualId: other }] },
      { ...second, list: [{ ...trade, fundKey: "S" }] },
    ].map((lastPage) => reject({ lastPage }))
  );
});

test("every stock page must echo the requested range if present, including Shanghai's partial end date", async () => {
  await Promise.all(
    [
      { startDate: "20261031" },
      { endDate: "20261116" },
      { endDate: "2026-11-30" },
    ].map((patch) => reject({ lastPage: { ...second, ...patch } }))
  );
});

test("a partial transaction on an otherwise complete final page invalidates the month", async () => {
  await reject({
    lastPage: { ...second, list: [{ ...trade, complete: false }] },
  });
});

test("nonempty fund history preserves the confirmed signed shares and exact amount without inventing prices or fees", async () => {
  const { accounts } = await read({ accounts: fund });
  assert.deepEqual(accounts[0]?.transactions, [
    {
      date: through,
      symbol: "009999",
      name: "合成基金",
      operation: "赎回",
      quantity: "-1000.125",
      amount: "1234.5000",
      price: null,
      cost: null,
      fee: null,
      note: null,
    },
  ]);
});

test("a merged fund directory permits both matching IDs in the confirmation header and its rows", async () => {
  const result = await read({
    accounts: merged,
    confirmations: {
      ...statement,
      fundId: "F",
      data: [{ ...confirmation, fundId: "F" }],
    },
  });
  assert.equal(result.accounts.length, 1);
  assert.equal(result.accounts[0]?.externalId, "fund:F");
  assert.deepEqual(
    result.accounts[0]?.transactions,
    (await read({ accounts: fund })).accounts[0]?.transactions
  );
});

test("a matching string cannot invent a fund alias or override a conflicting customer ID", async () => {
  await Promise.all(
    [
      [fund, { fundId: "F" }],
      [merged, { fundId: other }],
      [merged, { fundId: "F", custId: other }],
      [merged, { fundId: "F", manualId: "F" }],
    ].flatMap(([accounts, patch]) => [
      reject({ accounts, confirmations: { ...statement, ...patch } }),
      reject({
        accounts,
        confirmations: { ...statement, data: [{ ...confirmation, ...patch }] },
      }),
    ])
  );
});

test("the fund query cannot silently accept another month even if the row date looks valid", async () => {
  const input = (monthList: string) => ({
    accounts: fund,
    confirmations: { ...statement, monthList },
  });
  await reject(input("2026-10"), "period_mismatch");
  await reject(input("2026-13"), "invalid_data");
});

test("incomplete fund confirmations are rejected at row level", async () => {
  await reject({
    accounts: fund,
    confirmations: {
      ...statement,
      data: [{ ...confirmation, complete: false }],
    },
  });
});

for (const source of ["fund", "clearing"] as const) {
  test(`${source} tools without page parameters cannot accept a paginated response`, async () => {
    await Promise.all(
      [{ page: "1", maxPage: "2" }, { nextPage: "2" }, { pagination: {} }].map(
        (flags) =>
          source === "fund"
            ? reject({
                accounts: fund,
                confirmations: { ...statement, ...flags },
              })
            : reject({ clearings: { ...cleared, ...flags } })
      )
    );
  });
}

test("a clearing query's echoed dates describe the requested range, independently of each position's opening date", async () => {
  await Promise.all(
    [{ openDate: "2026-10-01" }, { closeDate: "2026-11-30" }].map((patch) =>
      reject({ clearings: { ...cleared, ...patch } })
    )
  );
});

test("a flagged incomplete clearing must not be saved alongside a valid clearing", async () => {
  await reject({
    clearings: {
      ...cleared,
      list: [closure, { ...closure, stockCode: "000003", complete: false }],
    },
  });
});

test("a malformed clearing cannot create a cross-period or unidentifiable closing", async () => {
  const cases = [
    [{ stockCode: null }, "invalid_data"],
    [{ closeDate: "20261118" }, "period_mismatch"],
    [{ closeDate: "20261025" }, "period_mismatch"],
    [{ closeDate: "20261131" }, "invalid_data"],
    [{ openDate: "2026-11-13" }, "invalid_data"],
    [{ totalProfit: other }, "invalid_data"],
  ] as const;
  await Promise.all(
    cases.map(([patch, reason]) =>
      reject(
        { clearings: { ...cleared, list: [{ ...closure, ...patch }] } },
        reason
      )
    )
  );
});

test("one monthly currency check covers both stock pages, all fills and the clearing", async () => {
  const accounts = {
    manual_id: [{ ...stock.manual_id[0], currencyCode: "CNY" }],
  };
  const inconsistent = { currency: "USD" };
  await Promise.all([
    reject({ accounts, lastPage: { ...second, ...inconsistent } }),
    reject({
      accounts,
      lastPage: { ...second, list: [{ ...trade, ...inconsistent }] },
    }),
    reject({ accounts, clearings: { ...cleared, ...inconsistent } }),
    reject({
      accounts,
      clearings: { ...cleared, list: [{ ...closure, ...inconsistent }] },
    }),
    reject({
      lastPage: { ...second, currency: "CNY" },
      clearings: { ...cleared, ...inconsistent },
    }),
  ]);
});

test("contradictory pagination flags cannot override an otherwise valid last stock page", async () => {
  await Promise.all(
    [
      { pagination: {} },
      { nextPage: "3" },
      { hasMore: "true" },
      { success: "false" },
      { complete: "false" },
    ].map((flags) => reject({ lastPage: { ...second, ...flags } }))
  );
});
