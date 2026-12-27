import assert from "node:assert/strict";
import test from "node:test";
import { readLedgerSnapshot } from "./ledger-data.js";
import { type CallHistory, monthEnd, readThsMonth } from "./ths-history.js";

const invalidResponse = /不完整/u;
const now = new Date("2026-11-30T16:05:00Z");
const zero = {
  start_asset: null,
  end_asset: null,
  profit: null,
  money_out: null,
  money_in: null,
};
const closed = {
  openDate: "2026-10-16",
  closeDate: "2026-11-20",
  stockCode: "000001",
  totalProfit: "123.4500",
  fee: 2,
};
const fixture: CallHistory = (name, args) => {
  const fund = args.custId === "C";
  switch (name) {
    case "promptAccountSelection":
      return Promise.resolve({
        fund_key: [{ id: "A", name: "股票" }],
        fund_id: [{ id: "C", name: "基金" }],
        cust_id: [{ id: "C", name: "基金" }],
      });
    case "queryMoneyHistory":
      return Promise.resolve({ list: [], page: "0", count: "0", maxPage: "0" });
    case "queryFundSummaryHistory":
      assert.deepEqual(args, { monthList: "2026-11", fundId: "", custId: "C" });
      return Promise.resolve({ data: [] });
    case "queryDayProfitSummary":
      assert.deepEqual(args, {
        date: "2026-11-02",
        fundKey: "A",
        fundId: "",
        custId: "",
        rzrqFundKey: "",
        manualId: "",
      });
      return Promise.resolve({ profitlossCode: [] });
    case "queryClearedPosition":
      assert.deepEqual(args, {
        openDate: "2026-11-01",
        closeDate: "2026-11-30",
        groupBy: "stock",
        fundKey: "A",
        manualId: "",
        rzrqFundKey: "",
      });
      return Promise.resolve({ list: [closed] });
    default:
      assert.deepEqual(args, {
        startDate: "2026-11-01",
        endDate: "2026-11-30",
        fundKey: fund ? "" : "A",
        fundId: "",
        custId: fund ? "C" : "",
        rzrqFundKey: "",
        manualId: "",
      });
      if (name === "queryAssetChangeSummary") {
        return Promise.resolve({
          stock: { ...zero, profit: 23, money_in: 100 },
          fund: zero,
        });
      }
      if (name === "queryDayCalendarSummary") {
        return Promise.resolve({
          profit_map: { profit_loss: fund ? null : 22 },
          profit_loss_list: fund
            ? []
            : { columns: ["date", "profit_loss"], rows: [["20261102", 22]] },
          profit_loss_code: fund
            ? []
            : {
                columns: ["market", "code", "name", "type", "profitloss"],
                rows: [["SZ", "000001", "测试", "stock", 21]],
              },
        });
      }
      return Promise.resolve({
        totalProfitLoss: fund ? 999 : 23,
        netValueTrend: fund
          ? [{ time: "20261225", dailyProfitLoss: 999 }]
          : [
              {
                time: "20261030",
                dailyProfitLoss: 999,
                netValueIndex: "1.0750",
              },
              { time: "20261102", dailyProfitLoss: 23, netAsset: "1,200.05" },
            ],
      });
  }
};

test("month ends use Shanghai dates and reject future or malformed input before discovery", async () => {
  assert.equal(monthEnd("2026-12", now), "2026-12-01");
  assert.equal(monthEnd("2024-02", now), "2024-02-29");
  await Promise.all(
    ["2026-13", "2027-01", "2026-1", "2026-00"].map((month) =>
      assert.rejects(
        readThsMonth(month, now, () => assert.fail("no network")),
        invalidResponse
      )
    )
  );
});

test("monthly history reconciles directory aliases and rejects a stray inactive fund quote as evidence", async () => {
  const result = await readThsMonth("2026-11", now, fixture);
  assert.equal(result.accounts.length, 2);
  const fund = result.accounts.find((a) => a.kind === "fund");
  const stock = result.accounts.find((a) => a.kind === "stock");
  assert.equal(fund?.profit, null);
  assert.equal(fund?.profitUnavailable, "outside-period");
  assert.equal(fund?.cash, null);
  assert.equal(fund?.cleared, null);
  assert.deepEqual(fund?.daily, []);
  assert.deepEqual(fund?.attribution, { total: null, days: [], items: [] });
  assert.equal(stock?.profit, "23");
  assert.deepEqual(stock?.openingNav, {
    date: "2026-10-30",
    netValue: "1.0750",
  });
  assert.equal(fund?.openingNav, undefined);
  assert.equal(stock?.attribution?.total, "22");
  assert.deepEqual(stock?.attribution?.days[0]?.items, []);
  assert.equal(stock?.attribution?.items[0]?.profit, "21");
  assert.equal(stock?.cash?.moneyIn, "100");
  assert.equal(stock?.cleared?.[0]?.profit, "123.4500");
  assert.equal(stock?.cleared?.[0]?.cycleCount, undefined);
  assert.equal(stock?.cleared?.[0]?.note, undefined);
  assert.deepEqual(stock?.daily, [
    {
      date: "2026-11-02",
      profit: "23",
      asset: null,
      netAsset: "1200.05",
      netValue: null,
    },
  ]);
});

function withCleared(response: unknown) {
  return readThsMonth("2026-11", now, (name, args) =>
    name === "queryClearedPosition"
      ? Promise.resolve(response)
      : fixture(name, args)
  );
}

test("daily details follow the deduplicated directory and never start before all books validate", async () => {
  const calls: Record<string, string>[] = [];
  const read = (fundDay: string) =>
    readThsMonth("2026-11", now, (tool, args) => {
      if (tool === "queryDayCalendarSummary") {
        return Promise.resolve({
          profit_map: { profit_loss: 1 },
          profit_loss_list: {
            columns: ["date", "profit_loss"],
            rows: [[args.custId ? fundDay : "20261102", 1]],
          },
          profit_loss_code: [],
        });
      }
      if (tool === "queryPnlSummary" && args.custId) {
        return Promise.resolve({
          totalProfitLoss: 1,
          netValueTrend: [{ time: "20261103", dailyProfitLoss: 1 }],
        });
      }
      if (tool === "queryDayProfitSummary") {
        calls.push(args);
        return Promise.resolve({ profitlossCode: [] });
      }
      return fixture(tool, args);
    });
  await assert.rejects(read("20261201"), invalidResponse);
  assert.equal(calls.length, 0);
  await read("20261103");
  const empty = {
    fundKey: "",
    rzrqFundKey: "",
    manualId: "",
    fundId: "",
    custId: "",
  };
  assert.deepEqual(
    new Set(calls),
    new Set([
      { ...empty, fundKey: "A", date: "2026-11-02" },
      { ...empty, custId: "C", date: "2026-11-03" },
    ])
  );
});

test("stock-grouped clearings retain the cycle count and optional local note", async () => {
  const { accounts } = await withCleared({
    fundKey: "A",
    list: [
      { ...closed, fundKey: "A", ocCount: "2", remark: "  分两次清仓  " },
      { ...closed, stockCode: "000002", ocCount: 1, remark: "" },
    ],
  });
  const rows = accounts.find((account) => account.kind === "stock")?.cleared;
  assert.deepEqual(
    rows?.map(({ cycleCount, note }) => ({ cycleCount, note })),
    [
      { cycleCount: 2, note: "分两次清仓" },
      { cycleCount: 1, note: null },
    ]
  );
});

test("malformed clearing counts, notes or account echoes abort the month", async () => {
  const invalidRows = [
    { fundKey: "B" },
    { manualId: "A" },
    { remark: "x".repeat(4097) },
    { remark: 1 },
    ...[
      null,
      false,
      0,
      -1,
      1.5,
      "",
      "0",
      "-1",
      "1.0",
      "1e3",
      Number.MAX_SAFE_INTEGER + 1,
      "9007199254740993",
    ].map((ocCount) => ({ ocCount })),
  ];
  const malformed = [
    { fundKey: "B", list: [] },
    { rzrqFundKey: "A", list: [closed] },
    ...invalidRows.map((fields) => ({ list: [{ ...closed, ...fields }] })),
  ];
  await Promise.all(
    malformed.map((response) =>
      assert.rejects(withCleared(response), invalidResponse)
    )
  );
});

test("partial data, invalid periods and duplicate daily points cannot become a monthly revision", async () => {
  const point = { time: "20261101", dailyProfitLoss: 1 };
  await Promise.all(
    [
      { truncated: true, netValueTrend: [] },
      { netValueTrend: [{ ...point, time: "20261201" }] },
      { netValueTrend: [point, point] },
      { netValueTrend: [{ time: "20261102" }] },
      { netValueTrend: [point, { ...point, time: "20261030" }] },
    ].map((bad) =>
      assert.rejects(
        readThsMonth("2026-11", now, (name, args) =>
          name === "queryPnlSummary" && args.fundKey
            ? Promise.resolve({ totalProfitLoss: 1, ...bad })
            : fixture(name, args)
        ),
        invalidResponse
      )
    )
  );
});

test("per-share prices never become aggregate cost basis", async () => {
  const [account] = await readLedgerSnapshot((name) =>
    Promise.resolve(
      name === "promptAccountSelection"
        ? { manual_id: [{ id: "A", name: "样例" }] }
        : {
            holdings: [
              { stockCode: "001", holdQuantity: "500", costPrice: "2.3000" },
            ],
          }
    )
  );
  assert.equal(account?.holdings[0]?.costPrice, "2.3000");
  assert.equal(account?.holdings[0]?.costBasis, undefined);
});

test("exclude a lone later quote only for a stock account with no conflicting activity", async () => {
  const read = (movement: string) =>
    readThsMonth("2026-11", now, (name, args) => {
      if (!args.fundKey) {
        return fixture(name, args);
      }
      if (name === "queryAssetChangeSummary") {
        return Promise.resolve({
          stock: { ...zero, money_in: movement, profit: "0" },
        });
      }
      if (name === "queryClearedPosition") {
        return Promise.resolve({ list: [] });
      }
      if (name === "queryDayCalendarSummary") {
        return Promise.resolve({
          profit_map: { profit_loss: 0 },
          profit_loss_code: [],
          profit_loss_list: [],
        });
      }
      if (name === "queryPnlSummary") {
        return Promise.resolve({
          totalProfitLoss: 0,
          netValueTrend: [
            { time: "20261220", dailyProfitLoss: 0, totalAsset: 0 },
          ],
        });
      }
      return fixture(name, args);
    });
  const result = await read("0");
  const stock = result.accounts.find((a) => a.kind === "stock");
  assert.equal(stock?.profitUnavailable, "outside-period");
  assert.equal(stock?.profit, null);
  assert.equal(stock?.cash, null);
  assert.deepEqual(stock?.daily, []);
  await assert.rejects(read("0.001"), invalidResponse);
  await assert.rejects(read("1e-9999999"), invalidResponse);
});
