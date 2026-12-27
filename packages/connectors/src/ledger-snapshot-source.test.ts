import assert from "node:assert/strict";
import test from "node:test";
import { readLedgerSnapshot } from "./ledger-data.js";
import { LedgerSourceError } from "./ledger-source.js";

const entry = { id: "A", name: "测试账户", currency: "CNY" };
const stock = { fund_key: [entry] };
const fund = { cust_id: [entry] };
const merged = { ...fund, fund_id: [entry] };
const other = "private-fixture-id";
const share = { stockCode: "000001", holdQuantity: "1" };
const unit = { fundCode: "000002", holdQuantity: "2" };
const emptyTable = { columns: [], rows: [] };

function read(accounts: unknown, response: unknown) {
  return readLedgerSnapshot((name) =>
    Promise.resolve(name === "promptAccountSelection" ? accounts : response)
  );
}

function reject(accounts: unknown, response: unknown) {
  return assert.rejects(
    read(accounts, response),
    (error: unknown) =>
      error instanceof Error &&
      error.message.includes("不完整") &&
      !error.message.includes(other)
  );
}

test("snapshot diagnostics distinguish explicit failures from malformed fields without keeping upstream values", async () => {
  const cases = [
    [{ fundKey: other }, "account_mismatch"],
    [{ currencyCode: "USD" }, "currency_mismatch"],
    [{ complete: false }, "incomplete"],
    [{ has_more: true }, "incomplete"],
    [{ nextCursor: other }, "pagination"],
    [{ maxPage: "2" }, "pagination"],
    [{ fundKey: 42 }, "invalid_data"],
    [{ currencyCode: [other] }, "invalid_data"],
    [{ complete: "false" }, "invalid_data"],
    [{ holdings: [{ ...share, holdQuantity: other }] }, "invalid_data"],
  ] as const;
  await Promise.all(
    cases.map(([patch, reason]) =>
      assert.rejects(
        read(stock, { holdings: [], ...patch }),
        (error: unknown) => {
          assert.ok(error instanceof LedgerSourceError);
          assert.equal(
            error.message,
            "投资账本返回了不完整或不受支持的数据，未保存此次导入"
          );
          assert.equal(error.cause, undefined);
          assert.deepEqual({ ...error }, { reason });
          return true;
        }
      )
    )
  );
});

test("stock echoes must match the selected directory group even for empty positions", async () => {
  await Promise.all([
    reject(stock, { fundKey: other, holdings: [] }),
    reject(stock, { manualId: "A", holdings: [] }),
    reject({ manual_id: [entry] }, { manualId: other, holdings: [] }),
    reject({ rzrq_fund_key: [entry] }, { rzrqFundKey: other, holdings: [] }),
  ]);
});

test("stock rows cannot contradict a matching account, even before zero positions are filtered", async () => {
  await Promise.all([
    reject(stock, {
      fundKey: "A",
      holdings: [share, { ...share, fundKey: other }],
    }),
    reject(stock, {
      holdings: [{ ...share, holdQuantity: "0", manualId: "A" }],
    }),
  ]);
});

function invalidHolding(accounts: unknown, response: unknown) {
  return assert.rejects(
    read(accounts, response),
    (error: unknown) =>
      error instanceof LedgerSourceError && error.reason === "position_mismatch"
  );
}

test("zero shares with a nonzero value cannot establish a flat opening position", async () => {
  await Promise.all([
    invalidHolding(stock, {
      holdings: [{ ...share, holdQuantity: "0", marketValue: "900" }],
    }),
    invalidHolding(stock, {
      holdings: [
        share,
        {
          stockCode: "000002",
          holdQuantity: "-0.00",
          stockMarketValue: "-0.01",
        },
      ],
    }),
  ]);
});

test("a zero stock balance cannot hide a nonzero quoted cost", async () => {
  await Promise.all(
    ["9", "-0.0001", "1e-400"].map((costPrice) =>
      invalidHolding(stock, {
        holdings: [
          { ...share, holdQuantity: "0.00", marketValue: "0", costPrice },
        ],
      })
    )
  );
});

test("fund objects and tables reject a nonzero value on a zero-share row", async () => {
  await Promise.all([
    invalidHolding(fund, {
      funds: [{ ...unit, holdQuantity: 0, marketValue: "12.50" }],
    }),
    invalidHolding(fund, {
      funds: {
        columns: ["fundcode", "fundcount", "fundvalue"],
        rows: [
          ["000002", "2", "50"],
          ["000003", "+.0", "-0.01"],
        ],
      },
    }),
  ]);
});

test("a secondary field cannot conceal a contradictory zero position", async () => {
  await Promise.all([
    invalidHolding(stock, {
      holdings: [
        {
          ...share,
          holdQuantity: "0",
          marketValue: "0",
          stockMarketValue: "900",
        },
      ],
    }),
    invalidHolding(fund, {
      funds: [{ ...unit, fundcount: "0", fundvalue: "0" }],
    }),
    invalidHolding(fund, {
      funds: [{ ...unit, holdQuantity: "0", fundcount: "2" }],
    }),
    invalidHolding(fund, {
      funds: [
        { ...unit, holdQuantity: "0", fundvalue: "0", marketValue: "12" },
      ],
    }),
  ]);
});

test("decimal zeros with missing or zero value and cost remain empty stock and fund positions", async () => {
  const snapshots = await Promise.all([
    read(stock, {
      holdings: [
        { ...share, holdQuantity: "0e3" },
        {
          stockCode: "000002",
          holdQuantity: "-0.00",
          marketValue: "+.0",
          costPrice: "0.0E-2",
        },
        {
          stockCode: "000003",
          holdQuantity: 0,
          marketValue: null,
          costPrice: "--",
        },
      ],
    }),
    read(fund, {
      funds: [
        { ...unit, holdQuantity: "+0." },
        { fundcode: "000003", fundcount: ".00", fundvalue: "-0.00" },
      ],
    }),
  ]);
  for (const [account] of snapshots) {
    assert.deepEqual(account?.holdings, []);
  }
});

test("fund account and table echoes require the requested account or a directory alias", async () => {
  await Promise.all([
    reject(fund, { custId: other, funds: [] }),
    reject(fund, { account: { fundId: "A" }, funds: [] }),
    reject({ fund_id: [entry] }, { fundId: other, funds: [] }),
    reject(merged, { fundId: "A", account: { custId: other }, funds: [] }),
    reject(merged, { custId: "A", funds: { ...emptyTable, fundId: other } }),
  ]);
});

test("both object and columnar fund rows validate echoes before filtering", async () => {
  await Promise.all([
    reject(fund, { funds: [{ ...unit, custId: other }] }),
    reject(merged, { funds: [{ ...unit, custId: "A", fundId: other }] }),
    reject(merged, {
      funds: {
        columns: ["fundcode", "fundcount", "fundId", "custId"],
        rows: [["000002", "0", "A", other]],
      },
    }),
  ]);
});

test("account currency claims must agree across directory, response and fund account", async () => {
  await Promise.all([
    reject(stock, { currency: "USD", holdings: [] }),
    reject(stock, { currency: "CNY", currencyCode: "USD", holdings: [] }),
    reject(fund, { currencyCode: "USD", funds: [] }),
    reject(fund, { account: { currency: "USD" }, funds: [] }),
    reject(fund, { funds: { ...emptyTable, currency: "USD" } }),
    reject(
      { cust_id: [{ id: "A", name: entry.name }] },
      {
        currency: "CNY",
        account: { currencyCode: "USD" },
        funds: [],
      }
    ),
  ]);
});

test("each holding must agree with its own currency code", async () => {
  const conflict = { currency: "HKD", currencyCode: "USD" };
  await Promise.all([
    reject(stock, { holdings: [{ ...share, ...conflict }] }),
    reject(fund, { funds: [{ ...unit, ...conflict }] }),
    reject(fund, {
      funds: {
        columns: ["fundcode", "currency", "currencyCode"],
        rows: [["000002", "HKD", "USD"]],
      },
    }),
  ]);
});

test("incomplete nested accounts and rows cannot become a full snapshot", async () => {
  await Promise.all([
    reject(stock, { holdings: [{ ...share, complete: false }] }),
    reject(fund, { account: { truncated: true }, funds: [] }),
    reject(fund, { funds: [{ ...unit, success: false }] }),
    reject(fund, {
      funds: { columns: ["fundcode", "hasMore"], rows: [["000002", true]] },
    }),
  ]);
});

test("position queries cannot silently import one page", async () => {
  await Promise.all([
    reject(stock, { page: 1, maxPage: 2, holdings: [] }),
    reject(stock, { holdings: [{ ...share, next_cursor: other }] }),
    reject(fund, { pagination: { hasMore: true }, funds: [] }),
    reject(fund, { account: { nextPage: 2 }, funds: [] }),
    reject(fund, { funds: { ...emptyTable, totalPages: 2 } }),
    reject(fund, { funds: [{ ...unit, has_more: true }] }),
  ]);
});

test("merged fund aliases can be echoed together and holdings can use a different currency", async () => {
  const results = await read(merged, {
    fundId: "A",
    account: { custId: "A", currencyCode: "cny" },
    funds: {
      fundId: "A",
      columns: ["fundcode", "fundId", "custId", "currency", "currencyCode"],
      rows: [["000002", "A", "A", "USD", "usd"]],
    },
  });
  assert.equal(results.length, 1);
  assert.equal(results[0]?.externalId, "fund:A");
  assert.equal(results[0]?.currency?.toUpperCase(), "CNY");
  assert.equal(results[0]?.holdings[0]?.currency, "USD");
});

test("matching names keep stock, manual and empty fund accounts separate", async () => {
  const results = await readLedgerSnapshot((name, args) => {
    if (name === "promptAccountSelection") {
      return Promise.resolve({ ...stock, manual_id: [entry], ...fund });
    }
    if (name === "queryFundAccount") {
      return Promise.resolve({
        ...args,
        account: { custId: "A" },
        funds: emptyTable,
      });
    }
    return Promise.resolve({
      ...args,
      hasMore: false,
      holdings: args.fundKey
        ? [{ ...share, fundKey: "A", currency: "HKD", currencyCode: "hkd" }]
        : [],
    });
  });
  assert.deepEqual(
    results.map(({ externalId, holdings }) => [
      externalId,
      holdings.map(({ currency }) => currency),
    ]),
    [
      ["fund_key:A", ["HKD"]],
      ["manual_id:A", []],
      ["fund:A", []],
    ]
  );
});

test("repeating the first account for a namesake aborts the entire snapshot", async () => {
  await reject(
    { fund_key: [{ ...entry, id: other }, entry] },
    { fundKey: other, holdings: [share] }
  );
});

test("an incomplete directory cannot turn a previously synced account into a deletion", async () => {
  await Promise.all([
    reject({ ...stock, page: 1, maxPage: 2 }, { holdings: [] }),
    reject({ fund_key: [{ ...entry, complete: false }] }, { holdings: [] }),
    reject({ fund_key: [], nextPage: "2" }, { holdings: [] }),
  ]);
});
