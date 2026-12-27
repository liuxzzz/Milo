import assert from "node:assert/strict";
import test from "node:test";
import type { ThsHistoryAccount } from "@milo/contracts";
import { attributeThsAccount, contributionRanking } from "./ths-attribution.js";

function account(
  profits: (string | null)[],
  total: string | null
): ThsHistoryAccount {
  const daily = { date: "2026-11-05", profit: total };
  return {
    kind: "stock",
    externalId: "fund_key:a",
    name: "example",
    currency: null,
    sourceAsOf: null,
    transactions: [],
    cleared: [],
    cash: null,
    profit: total,
    daily: [{ ...daily, asset: null, netAsset: null, netValue: null }],
    attribution: {
      total,
      days: [daily],
      items: profits.map((profit, i) => ({
        symbol: String(i),
        name: null,
        market: "SH",
        type: "stock",
        profit,
      })),
    },
  };
}

test("reconcile high precision instrument amounts, retain unexplained amounts and rank each sign", () => {
  const exact = attributeThsAccount(
    account(["0.004", "0.004", "0.002", "-0.01", "0"], "0.00")
  );
  assert.ok(exact?.reconciled);
  assert.equal(exact.difference?.toString(), "0");
  assert.deepEqual(
    contributionRanking(exact.lines).map((x) => x.symbol),
    ["0", "3", "1", "2", "4"]
  );
  const gap = attributeThsAccount(
    account(["12.2345", "-6.78", "-20", "9"], "2.45")
  );
  assert.ok(gap && !gap.reconciled);
  assert.equal(gap.subtotal.toString(), "-5.5455");
  assert.equal(gap.difference?.toString(), "7.9955");
  assert.deepEqual(
    contributionRanking(gap.lines, "loss").map((r) => r.symbol),
    ["2", "1"]
  );
  assert.deepEqual(
    contributionRanking(gap.lines, "gain").map((r) => r.symbol),
    ["0", "3"]
  );
});

test("a matching subtotal cannot hide a missing row, missing evidence or conflicting day", () => {
  const stale = account(["1"], "1");
  assert.ok(stale.attribution);
  stale.attribution.days = [{ date: "2026-11-06", profit: "1" }];
  assert.equal(attributeThsAccount(stale)?.daysAgree, false);
  assert.equal(attributeThsAccount(stale)?.reconciled, false);
  stale.attribution.total = "2";
  assert.equal(attributeThsAccount(stale)?.calendarAgrees, false);
  for (const value of [null, "1e99999", "1e-99999999999999999999"]) {
    const result = attributeThsAccount(account([value, "1"], "1"));
    assert.ok(result && !result.reconciled);
    assert.equal(result.incomplete, 1);
  }
  assert.equal(attributeThsAccount(account([], null))?.difference, null);
  assert.equal(attributeThsAccount(account(["1"], null))?.reconciled, false);
  stale.attribution = undefined;
  assert.equal(attributeThsAccount(stale), null);
});

test("rounding cannot conceal differences in either daily series or the subtotal", () => {
  assert.equal(
    attributeThsAccount(account(["0.996"], "1.004"))?.reconciled,
    false
  );
  const book = account(["2"], "2");
  const [day] = book.daily;
  assert.ok(book.attribution && day);
  book.attribution.days = [day.date, "2026-11-06"].map((date) => ({
    date,
    profit: "1",
  }));
  book.daily = book.attribution.days.map(({ date }) => ({
    ...day,
    date,
    profit: "1.004",
  }));
  assert.equal(attributeThsAccount(book)?.daysAgree, false);
});
