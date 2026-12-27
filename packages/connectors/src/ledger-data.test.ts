import assert from "node:assert/strict";
import test from "node:test";
import { type LedgerReadTool, readLedgerSnapshot } from "./ledger-data.js";

const emptyDirectory = {
  fund_key: [],
  manual_id: [],
  rzrq_fund_key: [],
  fund_id: [],
  cust_id: [],
};
const stockDirectory = {
  ...emptyDirectory,
  fund_key: [{ id: "A", name: "测试目录一" }],
};
const incomplete = /不完整或不受支持/u;

test("five account groups select only current-position tools and deduplicate a fund alias", async () => {
  const calls: [LedgerReadTool, Record<string, string>][] = [];
  const dir = {
    fund_key: [
      { id: "same", name: "测试股票", lastSyncTime: "2026-01-20 10:00:00" },
    ],
    rzrq_fund_key: [{ id: "test-credit", name: "测试信用" }],
    manual_id: [{ id: "same", name: "测试手工股票" }],
    fund_id: [
      { id: "A", name: "测试手工基金" },
      { id: "B", name: "测试别名" },
    ],
    cust_id: [{ id: "B", name: "测试基金" }],
  };
  const result = await readLedgerSnapshot((name, args) => {
    calls.push([name, args]);
    if (name === "promptAccountSelection") {
      return Promise.resolve(dir);
    }
    if (name === "queryStockPosition") {
      return Promise.resolve({
        holdings: args.fundKey
          ? [
              {
                stockCode: "000001",
                holdQuantity: "1.0000",
                marketValue: "1,234.567890123456789012",
                stockName: "测试证券",
              },
            ]
          : [],
      });
    }
    return Promise.resolve({
      account: { transDate: "2026-01-02" },
      funds: {
        columns: ["fundcode", "fundname", "fundcount", "fundvalue", "currency"],
        rows: [
          ["000002", "测试基金", "-0.25", "12.30", "CNY"],
          ["000003", "已退出", "0.00000", "0", "CNY"],
        ],
      },
    });
  });
  assert.deepEqual(calls, [
    ["promptAccountSelection", { scope: "all" }],
    ["queryStockPosition", { fundKey: "same", rzrqFundKey: "", manualId: "" }],
    [
      "queryStockPosition",
      { fundKey: "", rzrqFundKey: "test-credit", manualId: "" },
    ],
    ["queryStockPosition", { fundKey: "", rzrqFundKey: "", manualId: "same" }],
    ["queryFundAccount", { fundId: "A", custId: "" }],
    ["queryFundAccount", { fundId: "", custId: "B" }],
  ]);
  assert.deepEqual(
    result.map((x) => x.externalId),
    [
      "fund_key:same",
      "rzrq_fund_key:test-credit",
      "manual_id:same",
      "fund:A",
      "fund:B",
    ]
  );
  assert.deepEqual(result[0]?.holdings, [
    {
      symbol: "000001",
      name: "测试证券",
      quantity: "1.0000",
      marketValue: "1234.567890123456789012",
      currency: null,
    },
  ]);
  assert.equal(result[0]?.sourceAsOf, "2026-01-20 10:00:00");
  assert.deepEqual(result[1]?.holdings, []);
  assert.equal(result[1]?.sourceAsOf, null);
  assert.deepEqual(result[4], {
    externalId: "fund:B",
    name: "测试基金",
    sourceAsOf: "2026-01-02",
    currency: null,
    holdings: [
      {
        symbol: "000002",
        name: "测试基金",
        quantity: "-0.25",
        marketValue: "12.30",
        currency: "CNY",
      },
    ],
  });
});

test("empty remote directory and explicit empty holdings are legitimate complete results", async () => {
  const empty = await readLedgerSnapshot(() => Promise.resolve(emptyDirectory));
  assert.deepEqual(empty, []);
  const result = await readLedgerSnapshot((name) =>
    Promise.resolve(
      name === "promptAccountSelection" ? stockDirectory : { holdings: [] }
    )
  );
  assert.deepEqual(result[0]?.holdings, []);
});

function readMixedAccounts(funds: unknown) {
  return readLedgerSnapshot((name) => {
    if (name === "promptAccountSelection") {
      return Promise.resolve({
        ...stockDirectory,
        fund_id: [{ id: "F", name: "测试基金" }],
      });
    }
    if (name === "queryStockPosition") {
      return Promise.resolve({
        holdings: [{ stockCode: "000001", holdQuantity: "2" }],
      });
    }
    return Promise.resolve({ account: { totalAsset: 0 }, funds });
  });
}

test("an empty fund table without columns preserves the stock holdings and fund account", async () => {
  const result = await readMixedAccounts({ columns: [], rows: [] });
  assert.equal(result[0]?.holdings[0]?.symbol, "000001");
  assert.equal(result[1]?.externalId, "fund:F");
  assert.deepEqual(result[1]?.holdings, []);
  assert.ok(result[1] && !Object.hasOwn(result[1], "totalAsset"));
});

test("only a reported stock account total can supply the position denominator", async () => {
  const read = (totalAsset: unknown) =>
    readLedgerSnapshot((name) =>
      Promise.resolve(
        name === "promptAccountSelection"
          ? stockDirectory
          : {
              totalAsset,
              totalMarketValue: "5000.00",
              availableFunds: "100.00",
              holdings: [
                {
                  stockCode: "000001",
                  marketValue: "5000.00",
                  totalAsset: "8000.00",
                },
              ],
            }
      )
    );
  assert.equal(
    (await read("6,000.000000000000001"))[0]?.totalAsset,
    "6000.000000000000001"
  );
  assert.equal((await read(0))[0]?.totalAsset, "0");
  await Promise.all(
    [undefined, null, "", "--"].map(async (value) => {
      const [book] = await read(value);
      assert.ok(book && !Object.hasOwn(book, "totalAsset"));
    })
  );
  await Promise.all(
    [
      "12,34",
      "1e99999",
      "NaN",
      "1".repeat(81),
      Number.MAX_SAFE_INTEGER + 1,
    ].map((value) => assert.rejects(read(value), incomplete))
  );
});

test("missing source values remain unknown while zero value is distinct from absent quantity", async () => {
  const result = await readLedgerSnapshot((name) =>
    Promise.resolve(
      name === "promptAccountSelection"
        ? stockDirectory
        : {
            holdings: [
              {
                stockCode: "000001",
                marketValue: "0.00",
                holdQuantity: "--",
                costPrice: "10",
                currentPrice: "1.20",
              },
            ],
          }
    )
  );
  assert.deepEqual(result[0]?.holdings, [
    {
      symbol: "000001",
      marketValue: "0.00",
      costPrice: "10",
      quantity: null,
      name: null,
      currency: null,
    },
  ]);
});

test("malformed, incomplete and paginated responses abort the entire read", async () => {
  const badDirectories: unknown[] = [
    {},
    [],
    { ...emptyDirectory, manual_id: null },
    { ...emptyDirectory, fund_key: [{ id: "A" }] },
    { ...stockDirectory, hasMore: true },
  ];
  await Promise.all(
    badDirectories.map((data) =>
      assert.rejects(
        readLedgerSnapshot(() => Promise.resolve(data)),
        incomplete
      )
    )
  );
  const badStock: unknown[] = [
    {},
    { holdings: null },
    { holdings: [{}] },
    { holdings: [{ stockCode: "000001", marketValue: "12,3" }] },
    { holdings: [], nextCursor: "page-2" },
  ];
  await Promise.all(
    badStock.map((data) =>
      assert.rejects(
        readLedgerSnapshot((name) =>
          Promise.resolve(
            name === "promptAccountSelection" ? stockDirectory : data
          )
        ),
        incomplete
      )
    )
  );
  const badFunds = [
    { columns: ["fundcode", "fundvalue"], rows: [["000003"]] },
    { columns: [], rows: [["000003"]] },
    { columns: [], rows: [], hasMore: true },
    { columns: ["fundvalue"], rows: [] },
    { rows: [] },
    { columns: [] },
  ];
  await Promise.all(
    badFunds.map((funds) =>
      assert.rejects(readMixedAccounts(funds), incomplete)
    )
  );
});
