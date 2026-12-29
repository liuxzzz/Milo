import assert from "node:assert/strict";
import test from "node:test";
import { readThsMonth } from "./ths-history.js";

const now = new Date("2026-11-15T09:00:00Z");
const stock = { id: "A", name: "股票", currency: "CNY" };
const other = "private-fixture-id";
const cash = {
  start_asset: "1,000.00",
  end_asset: "1,120.00",
  money_in: "150",
  money_out: "-50",
  bonus: "7.50",
  profit: 20,
};
const day = { time: "20261115", totalAsset: 1120, dailyProfitLoss: 20 };
const summary = { totalProfitLoss: 20, netValueTrend: [day] };

interface Inputs {
  accounts?: unknown;
  assets?: unknown;
  pnl?: unknown;
}

function read({
  accounts = { fund_key: [stock] },
  assets = { stock: cash },
  pnl = summary,
}: Inputs) {
  const data = {
    promptAccountSelection: accounts,
    queryAssetChangeSummary: assets,
    queryPnlSummary: pnl,
    queryMoneyHistory: { list: [], page: "0", count: "0", maxPage: "0" },
    queryFundSummaryHistory: { data: [] },
    queryClearedPosition: { list: [] },
    queryDayCalendarSummary: {
      profit_map: { profit_loss: null },
      profit_loss_list: [],
      profit_loss_code: [],
    },
    queryDayProfitSummary: { profitlossCode: [] },
  };
  return readThsMonth("2026-11", now, (name) => Promise.resolve(data[name]));
}

function reject(input: Inputs) {
  return assert.rejects(
    read(input),
    (error: unknown) =>
      error instanceof Error &&
      error.message.includes("不完整") &&
      !error.message.includes(other)
  );
}

test("cash and P&L must belong to the requested account, including nested rows and a prior close", async () => {
  await Promise.all(
    [
      { assets: { fundKey: other, stock: cash } },
      { assets: { stock: { ...cash, manualId: "A" } } },
      { assets: { stock: { ...cash, fundKey: other } } },
      { pnl: { ...summary, fundKey: other } },
      { pnl: { ...summary, netValueTrend: [{ ...day, fundKey: other }] } },
      {
        pnl: {
          ...summary,
          netValueTrend: [{ time: "20261030", fundKey: other }, day],
        },
      },
    ].map(reject)
  );
});

test("monthly summary echoes must match the exact requested period including the partial last day", async () => {
  await Promise.all(
    [
      { startDate: "20261031" },
      { endDate: "2026-11-14" },
      { endDate: "20261130" },
      { endDate: "20261131" },
    ].flatMap((range) => [
      reject({ assets: { stock: cash, ...range } }),
      reject({ assets: { stock: { ...cash, ...range } } }),
      reject({ pnl: { ...summary, ...range } }),
    ])
  );
});

test("nested incomplete cash or valuation records cannot produce a successful import", async () => {
  await Promise.all(
    [
      { complete: false },
      { truncated: true },
      { hasMore: true },
      { success: false },
    ].flatMap((flags) => [
      reject({ assets: { stock: { ...cash, ...flags } } }),
      reject({ pnl: { ...summary, netValueTrend: [{ ...day, ...flags }] } }),
    ])
  );
});

test("conflicting account currencies cannot silently relabel a cash statement", async () => {
  const foreign = { currencyCode: "USD" };
  await Promise.all(
    [
      { accounts: { fund_key: [{ ...stock, ...foreign }] } },
      {
        accounts: { fund_id: [stock], cust_id: [{ id: "A", ...foreign }] },
        assets: { fund: cash },
      },
      { assets: { stock: cash, ...foreign } },
      { assets: { stock: { ...cash, ...foreign } } },
      { pnl: { ...summary, ...foreign } },
      { pnl: { ...summary, netValueTrend: [{ ...day, ...foreign }] } },
      {
        accounts: { fund_key: [{ id: "A", name: "股票" }] },
        assets: { stock: { ...cash, currency: "CNY" } },
        pnl: { ...summary, ...foreign },
      },
    ].map(reject)
  );
});

test("a summary cannot establish a missing directory currency or invent a fund alias", async () => {
  const accounts = { cust_id: [{ id: "F", name: "基金" }] };
  const result = await read({
    accounts,
    assets: { fund: { ...cash, currency: "USD" } },
    pnl: { ...summary, currencyCode: "usd" },
  });
  assert.equal(result.accounts[0]?.currency, null);
  assert.equal(result.accounts[0]?.cash?.moneyOut, "-50");
  await reject({ accounts, assets: { fundId: "F", fund: cash } });
});

test("valid summary echoes preserve signs and precision and do not reinterpret a prior close as the period", async () => {
  const range = { startDate: "20261101", endDate: "2026-11-15" };
  const { accounts } = await read({
    assets: {
      ...range,
      fundKey: "A",
      fund: null,
      stock: {
        ...cash,
        fundKey: "A",
        currencyCode: "cny",
        endDate: "20261115",
      },
    },
    pnl: {
      ...summary,
      ...range,
      startDate: "2026-11-01",
      currency: "CNY",
      manualId: "",
      netValueTrend: [
        { time: "2026-10-30", netValueIndex: "1.023" },
        { ...day, fundKey: "A", currencyCode: "CNY" },
      ],
    },
  });
  assert.equal(accounts[0]?.cash?.moneyOut, "-50");
  assert.equal(accounts[0]?.cash?.startAsset, "1000.00");
  assert.equal(accounts[0]?.cash?.bonus, "7.50");
  assert.equal(accounts[0]?.openingNav?.date, "2026-10-30");
  assert.equal(accounts[0]?.daily[0]?.date, "2026-11-15");
});

test("matching fund aliases, omitted fields and inactive fund quotes remain supported", async () => {
  const accounts = {
    fund_id: [{ id: "F", name: "基金", currencyCode: "USD" }],
    cust_id: [{ id: "F", currency: "usd" }],
  };
  const result = await read({
    accounts,
    assets: { fundId: "F", fund: null },
    pnl: {
      custId: "F",
      fundId: "F",
      startDate: null,
      endDate: "",
      totalProfitLoss: 999,
      netValueTrend: [{ time: "20261030", dailyProfitLoss: 999 }],
    },
  });
  assert.equal(result.accounts.length, 1);
  assert.equal(result.accounts[0]?.externalId, "fund:F");
  assert.equal(result.accounts[0]?.profitUnavailable, "outside-period");
  await reject({ accounts, assets: { fundId: other, fund: null } });
  await reject({
    accounts,
    assets: { fundId: "F", custId: other, fund: null },
  });
});

const reference = {
  time: "20261029",
  totalAsset: "1200",
  netAsset: "1100",
  netValueIndex: "1.0325",
  dailyProfitLoss: "6",
};
const repeated = { ...reference, time: "20261030", dailyProfitLoss: "0.00" };
test("one flat extra pre-month stock quote keeps the opening reference without adding a day", async () => {
  const result = await read({
    pnl: { ...summary, netValueTrend: [reference, repeated, day] },
  });
  assert.deepEqual(result.accounts[0]?.openingNav, {
    date: "2026-10-29",
    netValue: "1.0325",
  });
  assert.deepEqual(
    result.accounts[0]?.daily.map((item) => item.date),
    ["2026-11-15"]
  );
  assert.equal(result.accounts[0]?.profit, "20");
});
test("a second prior point cannot hide activity, uncertain balances, a wrong account or unordered dates", async () => {
  await Promise.all([
    ...[
      { dailyProfitLoss: null },
      { dailyProfitLoss: "1e-30" },
      { netValueIndex: "1.032500001" },
      { netAsset: null },
      { totalAsset: "1201" },
      { fundKey: other },
      { currency: "USD" },
      { truncated: true },
      { time: reference.time },
      { time: "20261028" },
      { time: "20261201" },
    ].map((fields) =>
      reject({
        pnl: {
          ...summary,
          netValueTrend: [reference, { ...repeated, ...fields }, day],
        },
      })
    ),
    reject({ pnl: { ...summary, netValueTrend: [reference, repeated] } }),
    reject({
      pnl: {
        ...summary,
        netValueTrend: [
          reference,
          repeated,
          { ...repeated, time: "20261031" },
          day,
        ],
      },
    }),
    reject({
      pnl: {
        ...summary,
        netValueTrend: [{ ...reference, time: "20260930" }, repeated, day],
      },
    }),
    reject({
      accounts: { fund_id: [{ id: "F", name: "示例" }] },
      assets: { fund: cash },
      pnl: { ...summary, netValueTrend: [reference, repeated, day] },
    }),
  ]);
});
