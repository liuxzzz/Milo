import assert from "node:assert/strict";
import test from "node:test";
import { thsMonthSchema } from "@milo/contracts";
import { readThsMonth } from "./ths-history.js";

const now = new Date("2024-02-15T15:30:00.000Z");
const days = {
  columns: ["profit_loss", "index", "date"],
  rows: [
    [12, 3456, "20240201"],
    ["--", 3457, "2024-02-15"],
  ],
};
const security = ["例证", "-1,000.1230", "000001", "stock", "SZ"];
const items = {
  columns: ["name", "profitloss", "code", "type", "market"],
  rows: [
    security,
    [null, null, "000001", "stock", "SH"],
    ["例证基金", 0, "000001", "fund", "SZ"],
  ],
};
const calendar = {
  profit_map: { profit_loss: 13 },
  profit_loss_list: days,
  profit_loss_code: items,
  privateField: "sensitive-fixture-id",
};

function read(
  data: unknown,
  details: (date: string) => Promise<unknown> = () =>
    assert.fail("No valid calendar dates to query")
) {
  return readThsMonth("2024-02", now, (tool, args) => {
    switch (tool) {
      case "promptAccountSelection":
        return Promise.resolve({ manual_id: [{ id: "A", name: "测试股票" }] });
      case "queryMoneyHistory":
        return Promise.resolve({
          list: [],
          page: "0",
          count: "0",
          maxPage: "0",
        });
      case "queryClearedPosition":
        return Promise.resolve({ list: [] });
      case "queryAssetChangeSummary":
        return Promise.resolve({ stock: null });
      case "queryPnlSummary":
        assert.equal(args.endDate, "2024-02-15");
        return Promise.resolve({ totalProfitLoss: 14, netValueTrend: [] });
      case "queryDayCalendarSummary":
        assert.deepEqual(args, {
          startDate: "2024-02-01",
          endDate: "2024-02-29",
          manualId: "A",
          fundId: "",
          custId: "",
          fundKey: "",
          rzrqFundKey: "",
        });
        return Promise.resolve(data);
      case "queryDayProfitSummary":
        assert.deepEqual(args, {
          date: args.date,
          manualId: "A",
          fundId: "",
          custId: "",
          fundKey: "",
          rzrqFundKey: "",
        });
        assert.ok(args.date);
        return details(args.date);
      default:
        return assert.fail("Unexpected tool");
    }
  });
}

test("calendar requests the entire month for one directory entry and preserves separate totals, signs and unknown values", async () => {
  const requested: string[] = [];
  let active = false;
  const {
    accounts: [account],
  } = await read(calendar, async (date) => {
    assert.equal(active, false);
    active = true;
    requested.push(date);
    await Promise.resolve();
    active = false;
    if (date === "2024-02-15") {
      return { date, profitlossCode: [] };
    }
    return {
      manualId: "A",
      date: "20240201",
      profitlossCode: {
        columns: [
          "market",
          "profitloss_rate",
          "code",
          "name",
          "profitloss",
          "type",
          "date",
          "manualId",
        ],
        rows: [["SZ", 0.5, "000001", "例证", "12.001", "stock", date, "A"]],
      },
    };
  });
  assert.deepEqual(requested, ["2024-02-01", "2024-02-15"]);
  assert.equal(account?.profit, "14");
  assert.equal(account?.currency, null);
  assert.deepEqual(account?.attribution, {
    total: "13",
    days: [
      {
        date: "2024-02-01",
        profit: "12",
        items: [
          {
            name: "例证",
            profit: "12.001",
            symbol: "000001",
            market: "SZ",
            type: "stock",
          },
        ],
      },
      { date: "2024-02-15", profit: null, items: [] },
    ],
    items: [
      {
        name: "例证",
        profit: "-1000.1230",
        symbol: "000001",
        market: "SZ",
        type: "stock",
      },
      {
        name: null,
        profit: null,
        symbol: "000001",
        market: "SH",
        type: "stock",
      },
      {
        name: "例证基金",
        profit: "0",
        symbol: "000001",
        market: "SZ",
        type: "fund",
      },
    ],
  });
});

test("legacy months omit day detail, distinct from days fetched with empty results", async () => {
  const month = await read(calendar, () =>
    Promise.resolve({
      profitlossCode: { columns: [], rows: [] },
    })
  );
  const firstDay = month.accounts[0]?.attribution?.days[0];
  assert.ok(firstDay);
  assert.deepEqual(firstDay.items, []);
  Reflect.deleteProperty(firstDay, "items");
  assert.deepEqual(thsMonthSchema.parse(month), month);
});

test("an explicitly empty calendar is distinct from a missing result", async () => {
  const empty = { columns: [], rows: [] };
  const result = await read({
    profit_map: { profit_loss: null },
    profit_loss_code: empty,
    profit_loss_list: empty,
  });
  assert.deepEqual(result.accounts[0]?.attribution, {
    days: [],
    items: [],
    total: null,
  });
});

async function reject(data: unknown) {
  await assert.rejects(
    read(data),
    (e: unknown) =>
      e instanceof Error &&
      e.message.includes("不完整") &&
      !e.message.includes("sensitive-fixture-id")
  );
}

test("pagination, incomplete tables, missing or duplicate headers and shifted cells discard the month", async () => {
  const bad = [
    { profit_map: {} },
    { manualId: "B" },
    { profit_map: { profit_loss: "sensitive-fixture-id" } },
    { truncated: true },
    { nextCursor: "sensitive-fixture-id" },
    { pagination: { page: 1, totalPages: 2 } },
    { profit_map: { profit_loss: null, has_more: "true" } },
    { profit_loss_list: { ...days, hasMore: true } },
    { profit_loss_code: { ...items, maxPage: "2" } },
    { profit_loss_list: { ...days, columns: ["date", "index", "date"] } },
    { profit_loss_list: { ...days, columns: ["profit_loss", "date", "date"] } },
    { profit_loss_list: { ...days, rows: [["20240202", 3]] } },
    { profit_loss_list: undefined },
    { profit_loss_code: [[...security]] },
    { profit_loss_code: { columns: ["code", "type"], rows: [] } },
    {
      profit_loss_code: {
        ...items,
        rows: [["例证", "unreadable", "000001", "stock", "SZ"]],
      },
    },
    {
      profit_loss_code: {
        ...items,
        rows: [["例证", 0, "000001", "stock", ""]],
      },
    },
  ];
  await Promise.all(bad.map((fields) => reject({ ...calendar, ...fields })));
});

test("one bad daily response aborts the entire month even after an earlier valid day", async () => {
  const malformed = [
    {},
    { profitlossCode: null },
    { profitlossCode: items, manualId: "sensitive-fixture-id" },
    { profitlossCode: [], fundKey: "A" },
    { profitlossCode: items, date: "20240201" },
    { profitlossCode: { ...items, tradeDate: "20240216" } },
    { profitlossCode: { ...items, rows: [security, security] } },
    { profitlossCode: { ...items, rows: [["x"]] } },
    {
      profitlossCode: {
        ...items,
        columns: [...items.columns, "date"],
        rows: [[...security, "20240216"]],
      },
    },
    {
      profitlossCode: {
        ...items,
        columns: [...items.columns, "manualId"],
        rows: [[...security, "B"]],
      },
    },
    { profitlossCode: { ...items, maxPage: 2 } },
    { profitlossCode: items, hasMore: true },
    { profitlossCode: items, complete: false },
  ];
  await Promise.all(
    malformed.map(async (bad) => {
      const requested: string[] = [];
      await assert.rejects(
        read(calendar, (date) => {
          requested.push(date);
          return Promise.resolve(
            date === "2024-02-01" ? { profitlossCode: items } : bad
          );
        }),
        (error: unknown) =>
          error instanceof Error &&
          error.message.includes("不完整") &&
          !error.message.includes("sensitive-fixture-id")
      );
      assert.deepEqual(requested, ["2024-02-01", "2024-02-15"]);
    })
  );
});

test("invalid, duplicate or future dates and duplicate market, type and symbol keys are rejected", async () => {
  await Promise.all([
    ...["20240131", "20240216", "20240230", "20240305"].map((date) =>
      reject({
        ...calendar,
        profit_loss_list: { ...days, rows: [[1, 2, date]] },
      })
    ),
    reject({
      ...calendar,
      profit_loss_list: {
        ...days,
        rows: [
          [1, 2, "20240202"],
          [3, 4, "2024-02-02"],
        ],
      },
    }),
    reject({
      ...calendar,
      profit_loss_code: {
        ...items,
        rows: [security, ["异名", 3, "000001", "stock", "SZ"]],
      },
    }),
  ]);
});

const invalidImport = /不完整/u;

test("only valid calendar dates outside the cutoff or the requested day establish a period mismatch", async () => {
  const byMonth = (date: string) =>
    read({
      ...calendar,
      profit_loss_list: { ...days, rows: [[1, 2, date]] },
    });
  const byDay = (date: string) =>
    read(calendar, () => Promise.resolve({ date, profitlossCode: [] }));
  await Promise.all([
    assert.rejects(byMonth("20240216"), { reason: "period_mismatch" }),
    assert.rejects(byMonth("20240230"), { reason: "invalid_data" }),
    assert.rejects(byDay("20240202"), { reason: "period_mismatch" }),
    assert.rejects(byDay("20240230"), { reason: "invalid_data" }),
  ]);
});

test("calendar echoes use the full leap month while its actual days respect the partial cutoff", async () => {
  const range = { startDate: "20240201", endDate: "2024-02-29" };
  const valid = {
    ...calendar,
    ...range,
    profit_map: { ...calendar.profit_map, ...range },
  };
  const details = (date: string) =>
    Promise.resolve({ startDate: date, endDate: date, profitlossCode: [] });
  const good = await read(valid, details);
  assert.equal(good.through, "2024-02-15");
  const conflicts = [
    { startDate: "20240131" },
    { endDate: good.through },
    { profit_map: { ...calendar.profit_map, endDate: "20240228" } },
    { profit_loss_code: { ...items, startDate: "20240202" } },
    {
      profit_loss_list: {
        columns: [...days.columns, "complete"],
        rows: [[5, 12, "20240215", false]],
      },
    },
  ];
  await Promise.all(
    conflicts.map((broken) =>
      assert.rejects(read({ ...valid, ...broken }, details), invalidImport)
    )
  );
});

test("the final daily lookup can supply the only currency evidence", async () => {
  const result = await read(calendar, (date) =>
    Promise.resolve({
      date,
      ...(date === "2024-02-15" && { currencyCode: "hkd" }),
      profitlossCode: [],
    })
  );
  assert.equal(result.accounts[0]?.currency, null);
  assert.equal(result.accounts[0]?.statementCurrency, "HKD");
});

test("a currency contradiction on the last day of a month with no directory currency still aborts the import", async () => {
  const response = { ...calendar, currency: "CNY" };
  const withDailyCode = (currencyCode: string) =>
    read(response, (date) =>
      Promise.resolve({
        date,
        profitlossCode:
          date === "2024-02-01"
            ? []
            : {
                columns: [...items.columns, "currencyCode"],
                rows: [[...security, currencyCode]],
              },
      })
    );
  const result = await withDailyCode("cny");
  assert.equal(result.accounts[0]?.currency, null);
  await assert.rejects(withDailyCode("USD"), invalidImport);
});
