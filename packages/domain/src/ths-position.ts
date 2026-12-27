import type { LedgerHolding, ThsHistoryAccount } from "@milo/contracts";
import { Decimal } from "decimal.js";
import { z } from "zod";
import { thsCurrencyCode, thsTradeSide } from "./ths-cycle.js";

type Row = ThsHistoryAccount["transactions"][number];
type Amount = Decimal | null;
interface Point {
  currency: string | null;
  holding: LedgerHolding | null;
  totalAsset?: string | undefined;
}
interface Input {
  closing?: Point | undefined;
  currency: string | null;
  opening?: Point | undefined;
  rows: Row[];
}
interface Effect {
  action: "建仓" | "加仓" | "减仓" | "清仓" | "重开";
  after: Decimal;
  before: Decimal;
  date: string;
}
interface Sale extends Omit<Effect, "action"> {
  basis: Decimal;
  netProceeds: Decimal;
  realized: Decimal;
  remaining: Decimal;
}
type Endpoint = ReturnType<typeof readThsPosition>;
interface Analysis {
  bought: Amount;
  closing: Endpoint | null;
  cost: { basis: Decimal; costPrice: Decimal; matches: boolean | null } | null;
  effects: Effect[];
  inferredClosing: Amount;
  inferredOpening: Amount;
  net: Amount;
  notes: string[];
  opening: Endpoint | null;
  reconciled: boolean;
  sales: Sale[];
  sold: Amount;
  valuation: {
    change: Decimal;
    quantityEffect: Decimal;
    unitValueEffect: Decimal;
  } | null;
  weightChange: Amount;
  weightEffects: {
    assetEffect: Decimal;
    quantityEffect: Decimal;
    unitValueEffect: Decimal;
  } | null;
}

// Match the decimal bounds and precision used by the closed-cycle replay.
const Money = Decimal.clone({
  precision: 448,
  rounding: Decimal.ROUND_HALF_UP,
});
// A 448-digit ratio can have an exponent from -238 to 242 after varying
// quantity. Keep enough digits to subtract and recombine those ratios exactly.
const Percentage = Money.clone({ precision: 960 });
const zero = new Money(0);
const numeric = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/iu;
const day = z.iso.date();

function amount(raw?: string | null) {
  if (!raw || raw.length > 80 || !numeric.test(raw)) {
    return null;
  }
  if (Math.abs(Number(raw.toLowerCase().split("e")[1] ?? 0)) > 144) {
    return null;
  }
  const value = new Money(raw);
  return value.isFinite() && Math.abs(value.e) <= 60 ? value : null;
}

/** A missing row in a verified complete snapshot establishes zero units.
 * A row with unavailable fields supplies no such evidence. */
export function readThsPosition(point: Point) {
  const { holding } = point;
  const notes: string[] = [];
  const accountCurrency = thsCurrencyCode(point.currency);
  const currency = holding
    ? thsCurrencyCode(holding.currency)
    : accountCurrency;
  const totalAsset = amount(point.totalAsset);
  const costPrice = amount(holding?.costPrice);
  const unitsHeld = holding ? amount(holding.quantity) : zero;
  const quantity = unitsHeld?.gte(0) ? unitsHeld : null;
  const value = holding ? amount(holding.marketValue) : zero;
  const marketValue =
    value?.gte(0) && !(quantity?.isZero() && value.gt(0)) ? value : null;
  if (!quantity) {
    notes.push("持仓数量缺失、为负或无效。");
  }
  if (!marketValue) {
    notes.push("持仓市值缺失、无效或与零持仓冲突。");
  }
  if (holding?.costPrice !== undefined && !costPrice) {
    notes.push("账本单位成本无效。");
  }
  let weightPercent: Amount = null;
  if (!(currency && currency === accountCurrency)) {
    notes.push("持仓与账户币种缺失或不一致，无法计算占比。");
  } else if (!totalAsset?.gt(0)) {
    notes.push("缺少有效的正数账户总资产，无法计算占比。");
  } else if (marketValue) {
    weightPercent = marketValue.mul(100).div(totalAsset);
  }
  return {
    accountCurrency,
    costPrice,
    currency,
    marketValue,
    notes,
    quantity,
    totalAsset,
    weightPercent,
  };
}

function validSource({ opening, closing, rows }: Input, notes: string[]) {
  const symbols = rows.map((row) => row.symbol);
  for (const point of [opening, closing]) {
    if (point?.holding) {
      symbols.push(point.holding.symbol);
    }
  }
  if (symbols.some((s) => !s?.trim()) || new Set(symbols).size > 1) {
    notes.push("证券代码缺失或不一致，无法确定同一持仓。");
    return false;
  }
  if (rows.some((row) => !day.safeParse(row.date).success)) {
    notes.push("流水日期无效，无法确认区间。");
    return false;
  }
  return true;
}

function sumQuantity(total: Amount, quantity: Amount) {
  return total && quantity?.gt(0) ? total.plus(quantity) : null;
}

// Preserve the unaffected side when one trade has an invalid quantity.
// Other operations can change units without being purchases or sales.
function trades(rows: Row[], out: Analysis) {
  let bought: Amount = zero;
  let sold: Amount = zero;
  let ordinary = true;
  const movements = new Map<string, Decimal>();
  for (const row of rows) {
    const side = thsTradeSide(row.operation);
    if (!side) {
      ordinary = false;
      continue;
    }
    const quantity = amount(row.quantity);
    if (side === "买入") {
      bought = sumQuantity(bought, quantity);
    } else {
      sold = sumQuantity(sold, quantity);
    }
    if (quantity?.gt(0)) {
      const change = side === "买入" ? quantity : quantity.neg();
      movements.set(row.date, (movements.get(row.date) ?? zero).plus(change));
    }
  }
  out.bought = bought;
  out.sold = sold;
  out.net = bought && sold ? bought.minus(sold) : null;
  if (!ordinary) {
    out.notes.push("另有普通买卖以外的操作，净买卖数量无法代表持仓变化。");
  }
  if (!out.net) {
    out.notes.push("成交数量缺失、非正或无效，无法核实净买卖数量。");
  }
  return ordinary && out.net ? movements : null;
}

function action(
  before: Decimal,
  after: Decimal,
  closed: boolean
): Effect["action"] {
  if (before.isZero()) {
    return closed ? "重开" : "建仓";
  }
  if (after.isZero()) {
    return "清仓";
  }
  return after.gt(before) ? "加仓" : "减仓";
}

function reconcile(
  movements: Map<string, Decimal>,
  ordered: boolean,
  out: Analysis
) {
  const start = out.opening?.quantity;
  const end = out.closing?.quantity;
  const before = start ?? (end && out.net ? end.minus(out.net) : null);
  if (!before || (out.opening && !start) || (out.closing && !end)) {
    out.notes.push("缺少可用的持仓数量，不能仅凭净买卖判断加减仓。");
    return;
  }
  if (before.lt(0)) {
    out.notes.push("按流水逆推的期初数量为负，无法核实持仓变化。");
    return;
  }
  let balance = before;
  const effects: Effect[] = [];
  let closed = false;
  for (const [date, change] of movements) {
    const after = balance.plus(change);
    if (after.lt(0)) {
      out.notes.push("卖出超过当时持仓，无法按普通买卖还原。");
      return;
    }
    effects.push({
      date,
      before: balance,
      after,
      action: action(balance, after, closed),
    });
    closed ||= after.isZero();
    balance = after;
  }
  if (end && !end.eq(balance)) {
    out.notes.push("持仓快照与流水数量不一致，无法核实加减仓和成本。");
    return;
  }
  if (!(start && end)) {
    out.inferredOpening = start ? null : before;
    out.inferredClosing = end ? null : balance;
    out.notes.push("单端推算假设区间流水完整，缺少另一端快照核对。");
    return;
  }
  out.reconciled = true;
  if (ordered) {
    out.effects = effects;
  }
}

function valuation(opening: Endpoint, closing: Endpoint) {
  if (
    !(
      opening.quantity?.gt(0) &&
      closing.quantity?.gt(0) &&
      opening.marketValue &&
      closing.marketValue
    )
  ) {
    return null;
  }
  const change = closing.marketValue.minus(opening.marketValue);
  // Hold the initial unit value fixed, then revalue the ending quantity.
  // Computing the residual preserves the identity for recurring decimals.
  const quantityEffect = closing.quantity
    .minus(opening.quantity)
    .mul(opening.marketValue)
    .div(opening.quantity);
  return {
    change,
    quantityEffect,
    unitValueEffect: change.minus(quantityEffect),
  };
}

function compareWeights(opening: Endpoint, closing: Endpoint, out: Analysis) {
  const { weightPercent: start, totalAsset } = opening;
  const { weightPercent: end, marketValue } = closing;
  if (!(start && end && totalAsset && marketValue)) {
    return;
  }
  out.weightChange = new Percentage(end).minus(start);
  if (
    !(
      out.valuation &&
      opening.marketValue &&
      opening.quantity &&
      closing.quantity
    )
  ) {
    return;
  }
  // First vary the holding at the opening denominator. Reusing the same
  // ratios at each boundary avoids a spurious residual for unchanged assets.
  const fixedChange = new Percentage(
    marketValue.mul(100).div(totalAsset)
  ).minus(start);
  const quantityOnly = opening.marketValue
    .mul(closing.quantity)
    .mul(100)
    .div(opening.quantity.mul(totalAsset));
  const quantityEffect = new Percentage(quantityOnly).minus(start);
  out.weightEffects = {
    quantityEffect,
    unitValueEffect: fixedChange.minus(quantityEffect),
    assetEffect: out.weightChange.minus(fixedChange),
  };
}

function fill(row: Row, step: Effect) {
  const price = amount(row.price);
  const fee = amount(row.fee);
  const reported = amount(row.amount);
  if (!(price?.gt(0) && fee?.gte(0) && reported)) {
    return null;
  }
  const buy = step.after.gt(step.before);
  const gross = price.mul(step.after.minus(step.before).abs());
  const cash = buy ? gross.plus(fee).neg() : gross.minus(fee);
  // A row can report gross turnover or a signed net cash flow. Entry cost
  // and the proceeds of a sale do not establish the remaining cost basis.
  return reported.abs().eq(gross) || reported.eq(cash) ? { buy, cash } : null;
}

function openingBasis(input: Input, opening: Endpoint, notes: string[]) {
  if (opening.quantity?.isZero()) {
    return zero;
  }
  const raw = input.opening?.holding?.costBasis;
  if (raw !== undefined) {
    const total = amount(raw);
    return total?.gte(0) ? total : null;
  }
  if (opening.quantity && opening.costPrice?.gt(0)) {
    notes.push("初始成本按期初账本单位成本乘持仓数量计算，未追溯此前交易。");
    return opening.quantity.mul(opening.costPrice);
  }
  return null;
}

function quotedPlaces(raw: string) {
  const [part, exp] = raw.toLowerCase().split("e");
  const places = part?.split(".")[1]?.length ?? 0;
  return Math.max(2, places - Number(exp ?? 0));
}

function matchesTotal(raw: string | undefined, basis: Decimal) {
  if (raw === undefined) {
    return true;
  }
  const total = amount(raw);
  return total?.gte(0) && basis.toDecimalPlaces(quotedPlaces(raw)).eq(total);
}

// The existing inventory replay prefers an explicit opening total and
// starts from zero for an empty holding. A sale also needs any other
// supplied cost evidence to agree with that starting point.
function matchesOpening(input: Input, opening: Endpoint, basis: Decimal) {
  const holding = input.opening?.holding;
  const quote = holding?.costPrice;
  const { quantity, costPrice } = opening;
  if (quantity?.isZero()) {
    return (
      (!holding ||
        holding.marketValue === null ||
        opening.marketValue?.isZero()) &&
      matchesTotal(holding?.costBasis, zero) &&
      (quote === undefined || costPrice?.isZero())
    );
  }
  return (
    quote === undefined ||
    (quantity &&
      costPrice?.gte(0) &&
      basis.div(quantity).toDecimalPlaces(quotedPlaces(quote)).eq(costPrice))
  );
}

function partialSale(step: Effect, cost: Decimal, netProceeds: Decimal): Sale {
  const { date, before, after } = step;
  const remaining = cost.mul(after).div(before);
  const basis = cost.minus(remaining);
  return {
    date,
    before,
    after,
    basis,
    remaining,
    netProceeds,
    realized: netProceeds.minus(basis),
  };
}

function replayCost(input: Input, rows: Row[], out: Analysis) {
  const { opening, closing, effects, notes } = out;
  if (!(opening && closing?.quantity?.gt(0) && effects.length)) {
    return;
  }
  const restart = effects.map((step) => step.action).lastIndexOf("重开");
  let basis = restart < 0 ? openingBasis(input, opening, notes) : zero;
  if (!basis) {
    notes.push("无法确定期初剩余成本，未复算含费成本。");
    return;
  }
  const sales: Sale[] = [];
  const uninterrupted = restart < 0 && matchesOpening(input, opening, basis);
  for (let i = Math.max(0, restart); i < rows.length; i += 1) {
    const step = effects[i];
    const row = rows[i];
    if (!(row && step)) {
      return;
    }
    const trade = fill(row, step);
    if (!trade) {
      notes.push(
        "成交单价、数量、费用与金额缺失或未核对一致，未复算含费成本。"
      );
      return;
    }
    // Buy fees increase inventory cost. A sale consumes the proportional
    // basis only; its fee changes proceeds, not the remaining unit cost.
    if (trade.buy) {
      basis = basis.minus(trade.cash);
    } else {
      const sale = partialSale(step, basis, trade.cash);
      basis = sale.remaining;
      sales.push(sale);
    }
  }
  const costPrice = basis.div(closing.quantity);
  const quote = input.closing?.holding?.costPrice;
  const matches =
    closing.costPrice && quote
      ? costPrice.toDecimalPlaces(quotedPlaces(quote)).eq(closing.costPrice)
      : null;
  out.cost = { basis, costPrice, matches };
  // A later bad fill or a contradictory endpoint invalidates every sale.
  if (
    uninterrupted &&
    matches &&
    matchesTotal(input.closing?.holding?.costBasis, basis)
  ) {
    out.sales = sales;
  }
}

function compareEndpoints(input: Input, rows: Row[], out: Analysis) {
  const { opening, closing } = out;
  if (!(out.reconciled && opening && closing)) {
    return;
  }
  const currency = thsCurrencyCode(input.currency);
  if (
    !currency ||
    [opening, closing].some(
      (point) =>
        point.accountCurrency !== currency || point.currency !== currency
    )
  ) {
    out.notes.push(
      "区间、快照与持仓币种缺失或不一致，未计算仓位变化、分解市值变化或复算成本。"
    );
    return;
  }
  out.valuation = valuation(opening, closing);
  compareWeights(opening, closing, out);
  if (!out.valuation) {
    out.notes.push("缺少两端持仓的有效单位估值，无法拆分市值变化。");
  }
  replayCost(input, rows, out);
}

/** The caller supplies one account, instrument and interval, with snapshot
 * dates verified against the exact boundaries of that interval. */
export function analyzeThsPosition(input: Input): Analysis {
  const out: Analysis = {
    bought: null,
    sold: null,
    net: null,
    opening: input.opening ? readThsPosition(input.opening) : null,
    closing: input.closing ? readThsPosition(input.closing) : null,
    inferredOpening: null,
    inferredClosing: null,
    reconciled: false,
    effects: [],
    sales: [],
    valuation: null,
    weightChange: null,
    weightEffects: null,
    cost: null,
    notes: [],
  };
  if (!validSource(input, out.notes)) {
    return out;
  }
  const rows = [...input.rows].sort((a, b) => a.date.localeCompare(b.date));
  const movements = trades(rows, out);
  if (!movements) {
    return out;
  }
  const ordered = movements.size === rows.length;
  if (!ordered) {
    out.notes.push("同日多笔缺少成交顺序，无法确认逐笔加减仓或复算含费成本。");
  }
  reconcile(movements, ordered, out);
  compareEndpoints(input, rows, out);
  return out;
}
