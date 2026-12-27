import assert from "node:assert/strict";
import test from "node:test";
import type { LedgerHolding, ThsHistoryAccount } from "@milo/contracts";
import { analyzeThsPosition, readThsPosition } from "./ths-position.js";

type Input = Parameters<typeof analyzeThsPosition>[0];
type Row = ThsHistoryAccount["transactions"][number];
const currency = "CNY";
const symbol = "000001";
const holding: LedgerHolding = {
  symbol,
  currency,
  name: "private-name",
  quantity: "2",
  marketValue: "20",
  costPrice: "9",
};
const opening = { holding, currency, totalAsset: "200" };
const closing = {
  holding: { ...holding, quantity: "3", marketValue: "36", costPrice: "9.66" },
  currency,
  totalAsset: "240",
};
const empty = { ...opening, holding: null };
const buy: Row = {
  symbol,
  name: holding.name,
  date: "2025-12-31",
  operation: "证券买入",
  quantity: "3",
  price: "10",
  amount: "-30.3",
  fee: "0.3",
  cost: "99999",
  note: "private-note",
};
const sell: Row = {
  ...buy,
  date: "2026-01-05",
  operation: "卖出",
  quantity: "2",
  price: "12",
  amount: "23.8",
  fee: "0.2",
};
const rows = [buy, sell];
const hidden = /private|"000001"|"99999"/u;
const hiddenInNotes = /000001|99999/u;
function analyze(patch: Partial<Input> = {}) {
  const input = { rows, opening, closing, currency, ...patch };
  const original = structuredClone(input);
  const result = analyzeThsPosition(input);
  assert.deepEqual(input, original);
  assert.doesNotMatch(JSON.stringify(result), hidden);
  assert.doesNotMatch(result.notes.join(""), hiddenInNotes);
  if (!result.cost?.matches) {
    assert.deepEqual(result.sales, []);
  }
  return result;
}

function weights({ weightChange, weightEffects }: ReturnType<typeof analyze>) {
  assert.ok(weightChange && weightEffects);
  const { quantityEffect, unitValueEffect, assetEffect } = weightEffects;
  assert.ok(
    quantityEffect.plus(unitValueEffect).plus(assetEffect).eq(weightChange)
  );
  return [weightChange, quantityEffect, unitValueEffect, assetEffect].map((d) =>
    d.toString()
  );
}

test("weight attribution holds opening assets fixed for quantity and valuation, then changes the denominator", () => {
  assert.deepEqual(weights(analyze()), ["5", "5", "3", "-3"]);
  const reduced = analyze({
    rows: [{ ...sell, quantity: "1", amount: "12" }],
    closing: {
      ...closing,
      totalAsset: "100",
      holding: { ...holding, marketValue: "8", quantity: "1" },
    },
  });
  assert.deepEqual(weights(reduced), ["-2", "-5", "-1", "4"]);
  const denominator = analyze({
    rows: [],
    closing: { ...opening, totalAsset: "160" },
  });
  assert.deepEqual(weights(denominator), ["2.5", "0", "0", "2.5"]);
  const unchanged = analyze({ rows: [], closing: opening });
  assert.deepEqual(weights(unchanged), ["0", "0", "0", "0"]);
});

test("zero inventory has a verified weight but no unit value to decompose", () => {
  const opened = analyze({ rows: [buy], opening: empty });
  const exited = analyze({ rows: [sell], closing: empty });
  const flat = analyze({ rows: [], opening: empty, closing: empty });
  assert.equal(opened.weightChange?.toString(), "15");
  assert.equal(exited.weightChange?.toString(), "-10");
  assert.equal(flat.weightChange?.toString(), "0");
  for (const result of [opened, exited, flat]) {
    assert.ok(result.reconciled);
    assert.equal(result.weightEffects, null);
  }
});

test("both weights require a positive denominator without blocking valuation or cash reconciliation", () => {
  for (const totalAsset of [undefined, "0", "-5", "NaN", "1e999"]) {
    for (const patch of [
      { opening: { ...opening, totalAsset } },
      { closing: { ...closing, totalAsset } },
    ]) {
      const result = analyze(patch);
      assert.ok(result.valuation && result.cost?.matches);
      assert.equal(result.weightChange, null);
      assert.equal(result.weightEffects, null);
    }
  }
});

test("weight effects retain differences smaller than one display unit and cancel repeating ratios", () => {
  const point = (marketValue: string, totalAsset: string) => ({
    ...opening,
    totalAsset,
    holding: { ...holding, marketValue },
  });
  const tiny = analyze({
    rows: [],
    opening: point("9007199254740992", "10000000000000000"),
    closing: point("9007199254740993", "10000000000000000"),
  });
  assert.deepEqual(weights(tiny), ["1e-14", "0", "1e-14", "0"]);
  assert.equal(
    tiny.opening?.weightPercent?.toFixed(2),
    tiny.closing?.weightPercent?.toFixed(2)
  );
  const repeating = analyze({
    opening: point("1000", "6000"),
    closing: {
      ...closing,
      totalAsset: "6500",
      holding: { ...closing.holding, marketValue: "2400" },
    },
    rows: [buy, sell],
  });
  weights(repeating);
  assert.equal(repeating.weightChange?.toFixed(2), "20.26");
  assert.equal(repeating.weightEffects?.quantityEffect.toFixed(2), "8.33");
  assert.equal(repeating.weightEffects?.unitValueEffect.toFixed(2), "15.00");
  assert.equal(repeating.weightEffects?.assetEffect.toFixed(2), "-3.08");
  const fixed = analyze({
    opening: point("2", "7"),
    closing: {
      ...closing,
      totalAsset: "7",
      holding: { ...closing.holding, marketValue: "3" },
    },
  });
  weights(fixed);
  assert.ok(fixed.weightEffects?.unitValueEffect.isZero());
  assert.ok(fixed.weightEffects?.assetEffect.isZero());
  // The quantity and unit effects nearly offset. Rounding either difference
  // again before adding them loses the last digits of the reported change.
  const opposing = analyze({
    rows: [{ ...buy, quantity: "6", amount: "-60.3" }],
    opening: {
      ...opening,
      totalAsset: "41",
      holding: { ...holding, quantity: "1", marketValue: "4" },
    },
    closing: {
      ...closing,
      totalAsset: "44",
      holding: { ...holding, quantity: "7", marketValue: "2" },
    },
  });
  weights(opposing);
  assert.equal(opposing.weightChange?.toFixed(2), "-5.21");
});

test("snapshot reports the original signed unit cost and divides by total account assets", () => {
  const point = readThsPosition({
    ...opening,
    currency: "cny",
    holding: { ...holding, costPrice: "-123.4500", costBasis: "890" },
  });
  assert.equal(point.quantity?.toString(), "2");
  assert.equal(point.marketValue?.toString(), "20");
  assert.equal(point.totalAsset?.toString(), "200");
  assert.equal(point.weightPercent?.toString(), "10");
  assert.equal(point.costPrice?.toString(), "-123.45");
  assert.equal(point.currency, point.accountCurrency);
  assert.deepEqual(point.notes, []);
  for (const patch of [
    { currency: "USD" },
    { currency: null },
    { holding: { ...holding, currency: null } },
    { totalAsset: undefined },
    { totalAsset: "-100" },
    { totalAsset: "0" },
    { totalAsset: "NaN" },
  ]) {
    const value = readThsPosition({ ...opening, ...patch });
    assert.equal(value.weightPercent, null);
    assert.ok(value.notes.join("").includes("占比"));
    assert.equal(value.marketValue?.toString(), "20");
  }
});

test("a missing snapshot, an absent holding and null fields are distinct", () => {
  const flat = readThsPosition(empty);
  assert.ok(flat.quantity?.isZero() && flat.marketValue?.isZero());
  assert.ok(flat.weightPercent?.isZero());
  assert.equal(flat.costPrice, null);
  for (const raw of [null, "-1", "1e999", "1e-9999999999999999999999", "NaN"]) {
    const point = readThsPosition({
      ...opening,
      holding: { ...holding, quantity: raw, marketValue: raw },
    });
    assert.equal(point.quantity, null);
    assert.equal(point.marketValue, null);
    assert.equal(point.weightPercent, null);
    assert.ok(point.notes.length > 0);
    assert.doesNotMatch(point.notes.join(""), hidden);
  }
  const inconsistent = readThsPosition({
    ...opening,
    holding: { ...holding, quantity: "0" },
  });
  assert.equal(inconsistent.marketValue, null);
  const unknown = analyze({ opening: undefined, closing: undefined });
  assert.equal(unknown.opening, null);
  assert.equal(unknown.closing, null);
  assert.equal(unknown.net?.toString(), "1");
  assert.ok(!(unknown.reconciled || unknown.effects.length));
  assert.equal(unknown.cost, null);
  assert.equal(unknown.valuation, null);
  assert.equal(unknown.weightChange, null);
  assert.equal(unknown.weightEffects, null);
});

test("independent moving average uses net cash or gross turnover, never entry cost or sale proceeds", () => {
  const result = analyze();
  assert.ok(result.reconciled);
  assert.deepEqual(
    [result.bought, result.sold, result.net].map((value) => value?.toString()),
    ["3", "2", "1"]
  );
  assert.deepEqual(
    result.effects.map((step) => [
      step.date,
      step.action,
      step.before.toString(),
      step.after.toString(),
    ]),
    [
      [buy.date, "加仓", "2", "5"],
      [sell.date, "减仓", "5", "3"],
    ]
  );
  assert.ok(result.notes.join("").includes("期初账本单位成本"));
  assert.equal(result.cost?.basis.toString(), "28.98");
  assert.equal(result.cost?.costPrice.toString(), "9.66");
  assert.equal(result.cost?.matches, true);
  assert.equal(result.valuation?.change.toString(), "16");
  assert.equal(result.valuation?.quantityEffect.toString(), "10");
  assert.equal(result.valuation?.unitValueEffect.toString(), "6");
  assert.equal(result.closing?.weightPercent?.toString(), "15");
  const gross = [
    { ...sell, amount: "24" },
    { ...buy, amount: "-30" },
  ];
  assert.deepEqual(analyze({ rows: gross }), result);
  const explicit = analyze({
    opening: { ...opening, holding: { ...holding, costBasis: "18" } },
  });
  assert.deepEqual(explicit.cost, result.cost);
  const mismatch = analyze({
    closing: { ...closing, holding: { ...closing.holding, costPrice: "-1" } },
  });
  assert.equal(mismatch.cost?.matches, false);
  assert.equal(mismatch.cost?.costPrice.toString(), "9.66");
  assert.equal(mismatch.closing?.costPrice?.toString(), "-1");
});

test("an empty opening with positive market value cannot anchor a sale", () => {
  const end = {
    ...closing,
    holding: { ...holding, quantity: "1", costPrice: "10.10" },
  };
  const conflict = {
    ...opening,
    holding: { ...holding, quantity: "0", costPrice: "0" },
  };
  assert.equal(analyze({ opening: empty, closing: end }).sales.length, 1);
  assert.deepEqual(analyze({ opening: conflict, closing: end }).sales, []);
});

test("each partial sale consumes its own moving cost and deducts its fee once", () => {
  const add = {
    ...buy,
    date: "2026-01-06",
    quantity: "1",
    price: "7",
    amount: "7",
    fee: "0.02",
  };
  const trim = {
    ...sell,
    date: "2026-01-07",
    quantity: "3",
    price: "8",
    amount: "24",
    fee: "0.11",
  };
  const end = {
    ...closing,
    holding: { ...holding, quantity: "1", costBasis: "9.00" },
  };
  const result = analyze({ rows: [trim, sell, add, buy], closing: end });
  assert.ok(result.notes.join("").includes("期初账本单位成本"));
  assert.deepEqual(
    result.sales.map((sale) => [
      sale.date,
      sale.before.toString(),
      sale.after.toString(),
      sale.basis.toString(),
      sale.remaining.toString(),
      sale.netProceeds.toString(),
      sale.realized.toString(),
    ]),
    [
      [sell.date, "5", "3", "19.32", "28.98", "23.8", "4.48"],
      [trim.date, "4", "1", "27", "9", "23.89", "-3.11"],
    ]
  );
  assert.ok(result.cost?.basis.eq(9));
  for (const patch of [{ fee: null }, { amount: "23.90" }, { fee: "-1" }]) {
    const invalid = analyze({
      rows: [buy, sell, add, { ...trim, ...patch }],
      closing: end,
    });
    assert.ok(invalid.reconciled);
    assert.equal(invalid.cost, null);
    assert.deepEqual(invalid.sales, []);
  }
});

test("sale costs preserve fractional fees and quantities above the safe integer range", () => {
  const costPrice = "1.000000000000000001";
  const sold = "9007199254740992";
  const { sales } = analyze({
    opening: {
      ...opening,
      holding: { ...holding, quantity: "9007199254740993", costPrice },
    },
    closing: { ...closing, holding: { ...holding, quantity: "1", costPrice } },
    rows: [{ ...sell, price: "1", quantity: sold, amount: sold, fee: "1e-18" }],
  });
  const [sale] = sales;
  assert.ok(sale);
  assert.equal(sale.basis.toString(), "9007199254740992.009007199254740992");
  assert.equal(sale.remaining.toString(), costPrice);
  assert.equal(
    sale.netProceeds.toString(),
    "9007199254740991.999999999999999999"
  );
  assert.equal(sale.realized.toString(), "-0.009007199254740993");
});

test("a verified flat opening permits recurring sale costs at the closing quote precision", () => {
  const fills = [
    { ...buy, price: "1", fee: "1", amount: "3" },
    { ...sell, price: "2", quantity: "1", amount: "1.8" },
  ];
  const end = { ...closing, holding: { ...holding, costPrice: "1.3333" } };
  const result = analyze({ opening: empty, rows: fills, closing: end });
  const [sale] = result.sales;
  assert.ok(sale);
  assert.equal(sale.basis.toFixed(16), "1.3333333333333333");
  assert.equal(sale.remaining.toFixed(16), "2.6666666666666667");
  assert.equal(sale.realized.toFixed(16), "0.4666666666666667");
  assert.ok(sale.remaining.plus(sale.basis).eq(4));
  const finer = analyze({
    opening: empty,
    rows: fills,
    closing: { ...end, holding: { ...holding, costPrice: "1.33330" } },
  });
  assert.equal(finer.cost?.matches, false);
  assert.deepEqual(finer.sales, []);
  const flat = { ...holding, quantity: "0", marketValue: "0", costPrice: "0" };
  for (const patch of [
    { costBasis: "0.00001" },
    { costBasis: "NaN" },
    { costPrice: "0.0001" },
    { costPrice: "-5" },
    { costPrice: "NaN" },
  ]) {
    const conflicting = analyze({
      opening: { ...opening, holding: { ...flat, ...patch } },
      rows: fills,
      closing: end,
    });
    assert.equal(conflicting.cost?.matches, true);
    assert.deepEqual(conflicting.sales, []);
  }
});

test("independent inventory results survive conflicting or incomplete sale evidence", () => {
  const { costPrice: _price, ...withoutPrice } = holding;
  const initial = { ...withoutPrice, costBasis: "18" };
  const explicit = analyze({ opening: { ...opening, holding: initial } });
  assert.equal(explicit.sales.length, 1);
  assert.ok(!explicit.notes.join("").includes("期初账本单位成本"));
  for (const costPrice of ["9.01", "-2", "NaN"]) {
    const result = analyze({
      opening: { ...opening, holding: { ...initial, costPrice } },
    });
    assert.ok(result.cost?.matches);
    assert.deepEqual(result.sales, []);
  }
  for (const costBasis of ["28.979", "-28.98", "NaN"]) {
    const result = analyze({
      closing: { ...closing, holding: { ...closing.holding, costBasis } },
    });
    assert.ok(result.cost?.matches);
    assert.deepEqual(result.sales, []);
  }
  const totalOnly = analyze({
    closing: {
      ...closing,
      holding: { ...withoutPrice, quantity: "3", costBasis: "28.98" },
    },
  });
  assert.equal(totalOnly.cost?.matches, null);
  assert.deepEqual(totalOnly.sales, []);
  for (const start of [withoutPrice, { ...holding, costBasis: "-18" }]) {
    const result = analyze({ opening: { ...opening, holding: start } });
    assert.equal(result.cost, null);
    assert.deepEqual(result.sales, []);
  }
});

test("a reopening suppresses partial sales on both sides of the flat position", () => {
  const result = analyze({
    opening: empty,
    rows: [
      buy,
      sell,
      { ...sell, date: "2026-01-06", quantity: "1", amount: "12" },
      { ...buy, date: "2026-01-07" },
      { ...sell, date: "2026-01-08" },
    ],
    closing: {
      ...closing,
      holding: { ...holding, quantity: "1", costPrice: "10.10" },
    },
  });
  assert.ok(result.reconciled && result.cost?.matches);
  assert.deepEqual(result.sales, []);
});

test("a zero opening permits an initial purchase and a later reopening starts a separate inventory", () => {
  const close = { ...sell, quantity: "3", amount: "36" };
  const reopen = { ...buy, date: "2026-01-06", amount: "45", price: "15" };
  const result = analyze({
    opening: empty,
    rows: [buy, close, reopen],
    closing: {
      ...closing,
      holding: { ...closing.holding, costPrice: "15.10" },
    },
  });
  assert.ok(result.reconciled);
  assert.deepEqual(
    result.effects.map((e) => e.action),
    ["建仓", "清仓", "重开"]
  );
  assert.equal(result.cost?.basis.toString(), "45.3");
  assert.equal(result.cost?.matches, true);
  assert.equal(result.valuation, null);
  const flat = analyze({ opening: empty, closing: empty, rows: [buy, close] });
  assert.ok(flat.reconciled);
  assert.equal(flat.cost, null);
  assert.equal(flat.valuation, null);
  assert.ok(flat.net?.isZero());
});

test("one boundary permits only conditional estimates, never an asserted opening or add", () => {
  for (const result of [
    analyze({ opening: undefined }),
    analyze({ closing: undefined }),
  ]) {
    assert.ok(!(result.reconciled || result.effects.length));
    assert.equal(
      result.inferredOpening?.toString(),
      result.opening ? undefined : "2"
    );
    assert.equal(
      result.inferredClosing?.toString(),
      result.closing ? undefined : "3"
    );
    assert.equal(result.valuation, null);
    assert.equal(result.weightChange, null);
    assert.equal(result.weightEffects, null);
    assert.equal(result.cost, null);
    assert.ok(result.notes.join("").includes("假设区间流水完整"));
  }
  const negative = analyze({ opening: undefined, closing: empty });
  assert.equal(negative.inferredOpening, null);
  assert.ok(negative.notes.join("").includes("为负"));
  const invalid = analyze({
    opening: { ...opening, holding: { ...holding, quantity: null } },
  });
  assert.equal(invalid.inferredOpening, null);
  assert.ok(!invalid.reconciled);
  assert.ok(invalid.opening?.weightPercent && invalid.closing?.weightPercent);
  assert.equal(invalid.weightChange, null);
  assert.equal(invalid.weightEffects, null);
});

test("same-day fills can explain endpoint values without establishing order", () => {
  const sameDay = analyze({ rows: [buy, { ...sell, date: buy.date }] });
  assert.ok(sameDay.reconciled);
  assert.equal(sameDay.net?.toString(), "1");
  assert.equal(sameDay.valuation?.change.toString(), "16");
  assert.deepEqual(weights(sameDay), ["5", "5", "3", "-3"]);
  assert.ok(!(sameDay.effects.length || sameDay.cost));
  assert.ok(sameDay.notes.join("").includes("同日"));
  const unchanged = analyze({
    rows: [],
    closing: { ...opening, holding: { ...holding, marketValue: "15" } },
  });
  assert.ok(unchanged.reconciled && unchanged.net?.isZero());
  assert.ok(unchanged.valuation?.quantityEffect.isZero());
  assert.equal(unchanged.valuation?.unitValueEffect.toString(), "-5");
  assert.deepEqual(weights(unchanged), ["-2.5", "0", "-2.5", "0"]);
  assert.equal(unchanged.cost, null);
});

test("identity, chronology, non-trade operations and contradictory balances block unsupported inferences", () => {
  const other = analyze({ rows: [buy, sell, { ...buy, operation: "转入" }] });
  assert.equal(other.net?.toString(), "1");
  assert.ok(other.notes.join("").includes("普通买卖以外"));
  const oversold = analyze({
    rows: [
      { ...sell, date: buy.date, quantity: "3" },
      { ...buy, date: sell.date, quantity: "4" },
    ],
  });
  assert.ok(oversold.notes.join("").includes("超过"));
  for (const result of [
    other,
    oversold,
    analyze({ closing: opening }),
    analyze({ rows: [{ ...buy, date: "2025-02-29" }, sell] }),
    analyze({ rows: [{ ...buy, symbol: "000002" }, sell] }),
    analyze({ rows: [{ ...buy, symbol: null }, sell] }),
  ]) {
    assert.ok(!(result.reconciled || result.effects.length));
    assert.equal(result.cost, null);
    assert.equal(result.valuation, null);
    assert.equal(result.weightChange, null);
    assert.equal(result.weightEffects, null);
    assert.ok(result.notes.length > 0);
  }
  for (const quantity of [
    null,
    "0",
    "-1",
    "1e999",
    "1e-99999999999999999999",
    "NaN",
  ]) {
    const result = analyze({ rows: [{ ...buy, quantity }, sell] });
    assert.equal(result.bought, null);
    assert.equal(result.sold?.toString(), "2");
    assert.equal(result.net, null);
    assert.equal(result.cost, null);
    assert.ok(!result.reconciled);
  }
});

test("invalid monetary fields block only calculations that depend on them", () => {
  for (const patch of [
    { price: "0" },
    { price: null },
    { amount: null },
    { amount: "30.3" },
    { amount: "30.299" },
    { fee: "-1" },
    { fee: null },
  ]) {
    const result = analyze({ rows: [{ ...buy, ...patch }, sell] });
    assert.ok(result.reconciled && result.valuation);
    assert.deepEqual(weights(result), ["5", "5", "3", "-3"]);
    assert.equal(result.cost, null);
    assert.ok(result.notes.join("").includes("费用"));
  }
  const missing = analyze({
    opening: { ...opening, holding: { ...holding, costPrice: "-2" } },
  });
  assert.equal(missing.opening?.costPrice?.toString(), "-2");
  assert.equal(missing.cost, null);
  assert.ok(missing.valuation);
  const noValue = analyze({
    closing: { ...closing, holding: { ...closing.holding, marketValue: null } },
  });
  assert.ok(noValue.cost?.matches);
  assert.equal(noValue.valuation, null);
  assert.equal(noValue.weightChange, null);
  assert.equal(noValue.weightEffects, null);
  for (const patch of [
    { currency: null },
    { currency: "XXX" },
    { currency: "USD" },
    { closing: { ...closing, currency: "USD" } },
    {
      closing: {
        ...closing,
        currency: "USD",
        holding: { ...closing.holding, currency: "USD" },
      },
    },
    { opening: { ...opening, holding: { ...holding, currency: null } } },
  ]) {
    const result = analyze(patch);
    assert.ok(result.reconciled && result.effects.length === 2);
    assert.equal(result.cost, null);
    assert.equal(result.valuation, null);
    assert.equal(result.weightChange, null);
    assert.equal(result.weightEffects, null);
    assert.ok(result.notes.join("").includes("币种"));
  }
});

test("preserve integer precision and round recurring unit prices only at the quoted scale", () => {
  const large = "9007199254740993";
  const exact = analyze({
    opening: empty,
    rows: [
      { ...buy, price: "1", amount: large, fee: "0.0001", quantity: large },
    ],
    closing: { ...closing, holding: { ...holding, quantity: large } },
  });
  assert.equal(exact.net?.toString(), large);
  assert.equal(exact.cost?.basis.toString(), `${large}.0001`);
  const third = analyze({
    opening: empty,
    rows: [{ ...buy, price: "1", fee: "1", amount: "3" }],
    closing: {
      ...closing,
      holding: { ...closing.holding, costPrice: "1.3333" },
    },
  });
  assert.equal(third.cost?.basis.toString(), "4");
  assert.equal(third.cost?.costPrice.toFixed(12), "1.333333333333");
  assert.equal(third.cost?.matches, true);
});
