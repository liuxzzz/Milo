import assert from "node:assert/strict";
import test from "node:test";
import type { ReviewTimeline } from "@milo/contracts";
import { simulateThsHold } from "./ths-hold.js";

const row: ReviewTimeline["items"][number] = {
  book: "stock",
  account: 1,
  ref: "#1-1",
  label: "合成",
  operation: "普通卖出成交",
  date: "2026-10-05",
  currency: "HKD",
  price: "12.3456",
  quantity: "125",
  fee: "1.23",
  amount: "1541.97",
};
const terms = { date: "2026-11-06", price: "13.50000001" };

test("one sale deducts fees once for gross, signed gross and net amounts, preserving fractional units", () => {
  for (const amount of ["1543.20", "-1543.20", "1541.97"]) {
    const r = simulateThsHold({ ...row, amount }, terms);
    assert.ok(typeof r !== "string", String(r));
    assert.equal(r.cash.toString(), "1541.97");
    assert.equal(r.marketValue.toString(), "1687.50000125");
    assert.equal(r.difference.toString(), "145.53000125");
  }
});

test("missing, ambiguous and conflicting sale evidence cannot be valued", () => {
  for (const patch of [
    { book: "fund" as const },
    { operation: "融资卖出" },
    { operation: "买入" },
    { operation: "卖出撤单" },
    { price: null },
    { amount: null },
    { quantity: null },
    { fee: null },
    { fee: "-1" },
    { amount: "1541.98" },
    { quantity: "0" },
    { price: "0" },
    { quantity: "1e20000" },
    { price: "1e-99999999999999999" },
    { holdCurrencyConflict: true as const },
    { currency: "XXX" },
  ]) {
    assert.equal(
      typeof simulateThsHold({ ...row, ...patch }, terms),
      "string",
      JSON.stringify(patch)
    );
  }
  for (const patch of [
    { date: "2026-10-04" },
    { date: "2026-11-31" },
    { price: "0" },
    { price: "99.123456789" },
    { price: "-1" },
    { price: "1e3" },
  ]) {
    assert.equal(typeof simulateThsHold(row, { ...terms, ...patch }), "string");
  }
});
