import assert from "node:assert/strict";
import test from "node:test";
import { LedgerSourceError } from "./ledger-source.js";
import { readTransactionCoverage } from "./ths-coverage.js";
import type { CallHistory } from "./ths-history.js";

const now = new Date("2026-12-17T16:00:00Z");
const month = "2026-12";
const subscription = {
  fundCode: "private-code",
  fundName: "private-fund",
  confirmDate: "20261217",
  opName: "基金申购确认",
  transCount: "50.00",
  transAmount: "100",
};
const hidden = /private|100\.50|50\.00/u;
function fixture(stocks: number[], funds = [subscription]) {
  const calls: string[] = [];
  const read: CallHistory = (tool, p) => {
    calls.push(tool);
    if (tool === "promptAccountSelection") {
      return Promise.resolve({
        fund_key: stocks.map((_, i) => ({
          id: String(i),
          name: "private-stock",
        })),
        fund_id: [{ id: "private-id", name: "private-account" }],
        cust_id: [{ id: "private-id", name: "private-account" }],
      });
    }
    if (tool === "queryFundSummaryHistory") {
      assert.deepEqual(p, {
        monthList: month,
        fundId: "",
        custId: "private-id",
      });
      return Promise.resolve({ data: funds });
    }
    assert.equal(tool, "queryMoneyHistory");
    assert.equal(p.endDate, "2026-12-18");
    const n = stocks[Number(p.fundKey)] ?? 0;
    const count = Number(p.count);
    const start = (Number(p.page) - 1) * count;
    const list = Array.from(
      { length: Math.max(0, Math.min(n - start, count)) },
      (_, i) => ({
        stockCode: "private-stock",
        entryMoney: "100.50",
        entryDate: "20261217",
        opName: "卖出",
        remark: `private-note-${start + i}`,
      })
    );
    return Promise.resolve({
      list,
      page: p.page,
      count: p.count,
      maxPage: String(Math.max(1, Math.ceil(n / count))),
    });
  };
  return { calls, read };
}
test("coverage distinguishes equal aggregate counts, preserves aliases and never emits transaction fields", async () => {
  const a = fixture([101, 0]);
  const b = fixture([51, 51], []);
  const included = await readTransactionCoverage(month, now, a.read, false);
  const absent = await readTransactionCoverage(month, now, b.read, false);
  assert.equal(included.stockMultiPageAccounts, 1);
  assert.equal(included.fundAccountsWithRecords, 1);
  assert.equal(included.subscriptions, 1);
  assert.equal(included.redemptions, 0);
  assert.equal(included.pageReplay, "off");
  assert.equal(absent.stockMultiPageAccounts, 0);
  assert.equal(absent.fundAccountsWithRecords, 0);
  assert.deepEqual(a.calls, [
    "promptAccountSelection",
    "queryMoneyHistory",
    "queryMoneyHistory",
    "queryMoneyHistory",
    "queryFundSummaryHistory",
  ]);
  assert.doesNotMatch(JSON.stringify(included), hidden);
});
test("an explicit replay splits only one eligible stock account and compares every normalized row in order", async () => {
  const { read, calls } = fixture(
    [0, 5, 7],
    [subscription, { ...subscription, opName: "赎回" }]
  );
  const result = await readTransactionCoverage(month, now, read, true);
  assert.equal(result.pageReplay, "matched");
  assert.equal(result.redemptions, 1);
  assert.equal(result.stockMultiPageAccounts, 0);
  assert.equal(calls.filter((t) => t === "queryMoneyHistory").length, 5);
  assert.equal(
    (await readTransactionCoverage(month, now, fixture([0, 1]).read, true))
      .pageReplay,
    "no_sample"
  );
});
test("invalid inputs, invalid or oversized records, inconsistent pages and changed row order cannot pass", async () => {
  const fail = () => assert.fail("invalid date reached the provider");
  await assert.rejects(
    readTransactionCoverage("2027-01", now, fail, true),
    LedgerSourceError
  );
  await assert.rejects(
    readTransactionCoverage(
      month,
      now,
      fixture([], [{ ...subscription, fundName: "x".repeat(257) }]).read,
      false
    ),
    LedgerSourceError
  );
  const cases = [
    ["order", "incomplete"],
    ["header", "pagination"],
    ["date", "period_mismatch"],
  ] as const;
  await Promise.all(
    cases.map(async ([type, reason]) => {
      const { read } = fixture([4]);
      const changed: CallHistory = async (tool, p) => {
        const raw = await read(tool, p);
        if (tool !== "queryMoneyHistory" || p.count === "100") {
          return raw;
        }
        const result = raw as { list: unknown[] };
        if (type === "order") {
          return { ...result, list: [...result.list].reverse() };
        }
        return type === "header"
          ? { ...result, maxPage: "3" }
          : { ...result, startDate: "2026-11-01" };
      };
      await assert.rejects(
        readTransactionCoverage(month, now, changed, true),
        (e: unknown) => e instanceof LedgerSourceError && e.reason === reason
      );
    })
  );
});
