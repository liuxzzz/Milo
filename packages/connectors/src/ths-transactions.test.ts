import assert from "node:assert/strict";
import test from "node:test";
import { type Account, ledgerSource } from "./ledger-source.js";
import { readTransactions } from "./ths-transactions.js";

const month = "2026-01";
const through = "2026-01-23";
const invalid = /不完整或不受支持/u;
const stock: Account = {
  id: "A",
  group: "fund_key",
  externalId: "fund_key:A",
  name: "测试",
  currency: null,
  sourceAsOf: null,
};
const fund: Account = { ...stock, group: "cust_id", externalId: "fund:A" };
const row = {
  entryDate: through,
  opName: "买入",
  stockCode: "000001",
  stockName: "测试证券",
  entryCount: "100",
  entryPrice: "10.0000",
  entryMoney: "-1,005.00",
  feeTotal: "5.00",
  entryCost: "10.05",
  remark: "示例备注",
};
const page = { page: "1", count: "100", maxPage: "1", list: [row] };
const empty = { page: "0", count: "0", maxPage: "0", list: [] };
const firstPage = {
  ...page,
  maxPage: "2",
  list: Array.from({ length: 100 }, () => row),
};
const lastPage = { ...page, page: "2", maxPage: "2" };
const fundRow = {
  fundCode: "000002",
  fundName: "测试基金",
  opName: "申购",
  transCount: "0.012",
  transAmount: "50.00",
  confirmDate: "20260121",
  accountName: "private-fixture-name",
};

test("stock history uses the selected directory group and preserves identical trades across pages", async () => {
  const calls: Record<string, string>[] = [];
  const entries = await readTransactions(
    ledgerSource(stock),
    month,
    through,
    (name, args) => {
      assert.equal(name, "queryMoneyHistory");
      calls.push(args);
      return Promise.resolve(args.page === "1" ? firstPage : lastPage);
    }
  );
  assert.deepEqual(
    calls,
    ["1", "2"].map((requested) => ({
      page: requested,
      count: "100",
      startDate: "2026-01-01",
      endDate: through,
      fundKey: "A",
      rzrqFundKey: "",
      manualId: "",
    }))
  );
  assert.equal(entries.length, 101);
  assert.deepEqual(entries.at(-1), entries[0]);
  assert.deepEqual(entries[0], {
    date: through,
    operation: "买入",
    symbol: "000001",
    name: "测试证券",
    price: "10.0000",
    quantity: "100",
    amount: "-1005.00",
    fee: "5.00",
    cost: "10.05",
    note: "示例备注",
  });
});

test("cash movements can have no security, quantity, or fee", async () => {
  const result = await readTransactions(
    ledgerSource({ ...stock, group: "manual_id", externalId: "manual_id:A" }),
    month,
    through,
    (_name, args) => {
      assert.deepEqual(
        [args.manualId, args.fundKey, args.rzrqFundKey],
        ["A", "", ""]
      );
      return Promise.resolve({
        ...page,
        list: [{ entryDate: through, opName: "转入", entryMoney: "100.00" }],
      });
    }
  );
  assert.deepEqual(result, [
    {
      date: through,
      operation: "转入",
      quantity: null,
      amount: "100.00",
      symbol: null,
      name: null,
      price: null,
      fee: null,
      cost: null,
      note: null,
    },
  ]);
});

test("explicitly empty credit and fund accounts produce no entries", async () => {
  const credit = await readTransactions(
    ledgerSource({
      ...stock,
      group: "rzrq_fund_key",
      externalId: "rzrq_fund_key:A",
    }),
    month,
    through,
    (_name, args) => {
      assert.deepEqual(
        [args.rzrqFundKey, args.fundKey, args.manualId],
        ["A", "", ""]
      );
      return Promise.resolve(empty);
    }
  );
  assert.deepEqual(credit, []);
  const result = await readTransactions(
    ledgerSource({ ...fund, group: "fund_id" }),
    month,
    through,
    (_name, args) => {
      assert.deepEqual(args, { monthList: month, fundId: "A", custId: "" });
      return Promise.resolve({ data: [], columnDescriptions: {} });
    }
  );
  assert.deepEqual(result, []);
});

test("fund history uses the confirmation date and leaves absent costs unknown", async () => {
  const entries = await readTransactions(
    ledgerSource(fund),
    month,
    through,
    (name, args) => {
      assert.equal(name, "queryFundSummaryHistory");
      assert.deepEqual(args, { monthList: month, fundId: "", custId: "A" });
      return Promise.resolve({ data: [fundRow] });
    }
  );
  assert.deepEqual(entries, [
    {
      symbol: "000002",
      name: "测试基金",
      operation: "申购",
      date: "2026-01-21",
      quantity: "0.012",
      amount: "50.00",
      price: null,
      fee: null,
      cost: null,
      note: null,
    },
  ]);
});

test("inconsistent pagination cannot publish a partial stock history", async () => {
  const malformed = [
    { ...page, maxPage: "101" },
    { ...page, maxPage: "2" },
    { ...page, count: "5" },
    { ...page, page: "2" },
    { ...page, maxPage: "01" },
    { ...empty, list: [row] },
    { ...page, hasMore: true },
    { ...page, list: [...firstPage.list, row] },
  ];
  await Promise.all(
    malformed.map((data) =>
      assert.rejects(
        readTransactions(ledgerSource(stock), month, through, () =>
          Promise.resolve(data)
        ),
        invalid
      )
    )
  );
  const corruptSecondPages = [
    firstPage,
    empty,
    { ...lastPage, list: [] },
    { ...lastPage, maxPage: "3", list: firstPage.list },
  ];
  await Promise.all(
    corruptSecondPages.map((second) =>
      assert.rejects(
        readTransactions(ledgerSource(stock), month, through, (_name, args) =>
          Promise.resolve(args.page === "1" ? firstPage : second)
        ),
        invalid
      )
    )
  );
});

test("wrong accounts, omitted fields, invalid decimals and out-of-range dates abort the read without echoing upstream values", async () => {
  const invalidStocks = [
    { ...page, fundKey: "private-fixture-id" },
    { ...page, manualId: "A" },
    ...[
      { fundKey: "B" },
      { opName: "" },
      { entryDate: "2026-01-24" },
      { entryDate: "2025-12-31" },
      { entryPrice: "private-fixture-value" },
      { entryCount: null, entryMoney: null },
    ].map((fields) => ({ ...page, list: [{ ...row, ...fields }] })),
  ];
  const invalidFunds = [
    {},
    { data: [], nextCursor: "private-fixture-id" },
    { data: [[]] },
    ...[
      { confirmDate: "20260132" },
      { confirmDate: "2026-01-31" },
      { fundCode: null },
      { opName: null },
      { transAmount: "bad" },
      { custId: "B" },
    ].map((fields) => ({ data: [{ ...fundRow, ...fields }] })),
  ];
  const rejects = (account: Account, data: unknown) =>
    assert.rejects(
      readTransactions(ledgerSource(account), month, through, () =>
        Promise.resolve(data)
      ),
      (error: unknown) =>
        error instanceof Error &&
        invalid.test(error.message) &&
        !error.message.includes("private-fixture")
    );
  await Promise.all([
    ...invalidStocks.map((data) => rejects(stock, data)),
    ...invalidFunds.map((data) => rejects(fund, data)),
  ]);
});
