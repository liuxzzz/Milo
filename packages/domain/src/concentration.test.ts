import assert from "node:assert/strict";
import test from "node:test";
import { accountConcentration } from "./concentration.js";

const row = (
  symbol: string,
  currency: string | null,
  marketValue: string | null
) => ({ symbol, currency, marketValue, name: null });
test("separates currencies and ranks decimal market values within one account", () => {
  const { groups } = accountConcentration([
    row("A", "USD", "0.1"),
    row("B", "USD", "0.2"),
    row("C", "USD", "0.3"),
    row("D", "USD", "0.4"),
    row("E", "CNY", "50"),
  ]);
  assert.deepEqual(groups[0], {
    currency: "USD",
    names: ["D", "C", "B"],
    subtotal: "0.9",
    total: "1",
    percent: "90.00",
  });
  assert.equal(groups[1]?.percent, "100.00");
});
test("zero, unknown and short positions do not produce misleading percentages", () => {
  assert.equal(
    accountConcentration([row("A", "USD", "0")]).groups[0]?.percent,
    null
  );
  for (const position of [
    row("A", "USD", null),
    row("A", null, "10"),
    row("A", "USD", "-1"),
    row("A", "USD", "NaN"),
  ]) {
    assert.ok(accountConcentration([position]).reason);
  }
});
