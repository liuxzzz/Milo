import type { ThsHistoryAccount } from "@milo/contracts";
import { Decimal } from "decimal.js";
import { z } from "zod";

type Transactions = ThsHistoryAccount["transactions"];
type Closed = NonNullable<ThsHistoryAccount["cleared"]>[number];
type Side = "买入" | "卖出";
interface QuantityEffect {
  after: Decimal;
  before: Decimal;
  side: Side;
}
interface Effect extends QuantityEffect {
  basis: Decimal;
  realized: Decimal | null;
}
interface QuantityCycle {
  bought: Decimal;
  first: number;
  last: number;
  sold: Decimal;
}
interface PricedCycle extends QuantityCycle {
  fees: Decimal;
  profit: Decimal;
}

// THS allows 80-character decimal strings, including scientific notation.
// With exponents bounded to ±60 a product can span 122 integer places and
// 278 fractional places. Keep headroom for totals and moving-cost division.
const Money = Decimal.clone({
  precision: 448,
  rounding: Decimal.ROUND_HALF_UP,
});
const numeric = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/iu;
const ordinary = /^(?:证券|股票|普通)?(?<side>买入|卖出)(?:成交)?$/u;
const currencyCodes = new Set(Intl.supportedValuesOf("currency"));
const currencyLetters = /^[A-Za-z]{3}$/u;
const day = z.iso.date();

export function thsCurrencyCode(raw: string | null) {
  const text = raw?.trim();
  if (!(text && currencyLetters.test(text))) {
    return null;
  }
  const code = text.toUpperCase();
  return currencyCodes.has(code) ? code : null;
}

function amount(value: string | null) {
  if (!value || value.length > 80 || !numeric.test(value)) {
    return null;
  }
  // Check the original exponent before Decimal can underflow to zero.
  if (Math.abs(Number(value.toLowerCase().split("e")[1] ?? 0)) > 144) {
    return null;
  }
  const parsed = new Money(value);
  return parsed.isFinite() && Math.abs(parsed.e) <= 60 ? parsed : null;
}

function sameCents(a: Decimal, b: Decimal) {
  return (
    a.toDecimalPlaces(2).eq(b.toDecimalPlaces(2)) &&
    a.minus(b).toDecimalPlaces(2).isZero()
  );
}

function checkCoverage(rows: Transactions, closed: Closed): string | undefined {
  if (
    rows[0]?.date !== closed.openDate ||
    rows.at(-1)?.date !== closed.closeDate
  ) {
    return "首末笔日期与建仓、清仓日期不一致，无法确认完整周期。";
  }
  if (
    !closed.symbol?.trim() ||
    rows.some((row) => row.symbol !== closed.symbol)
  ) {
    return "证券代码缺失或不一致，无法确认同一标的。";
  }
  let previous = "";
  for (const row of rows) {
    if (!day.safeParse(row.date).success || row.date < previous) {
      return "流水日期无效或未按日期升序排列。";
    }
    if (row.date === previous) {
      return "同日存在多笔流水，缺少成交时间，无法确认先后和逐笔余量。";
    }
    previous = row.date;
  }
  return undefined;
}

export function thsTradeSide(operation: string): Side | undefined {
  const side = ordinary.exec(operation)?.groups?.side;
  return side === "买入" || side === "卖出" ? side : undefined;
}

function reject(reason: string) {
  return { ok: false as const, reason };
}

/** The movement in units is independently verifiable even if cash amounts
 * cannot be reconciled. Its result must not imply any monetary conclusion. */
export function traceThsQuantity(rows: Transactions, closed: Closed) {
  const issue = checkCoverage(rows, closed);
  if (issue) {
    return reject(issue);
  }
  const expected = closed.cycleCount === undefined ? 1 : closed.cycleCount;
  let bought = new Money(0);
  let sold = new Money(0);
  let settled = new Money(0);
  const effects: QuantityEffect[] = [];
  const cycles: QuantityCycle[] = [];
  for (const row of rows) {
    const side = thsTradeSide(row.operation);
    if (!side) {
      return reject("周期中含普通买卖以外的操作，无法据此复算。");
    }
    const quantity = amount(row.quantity);
    if (!quantity?.gt(0)) {
      return reject("成交数量缺失、非正或超出支持范围。");
    }
    const before = bought.minus(sold);
    if (side === "买入") {
      bought = bought.plus(quantity);
    } else {
      sold = sold.plus(quantity);
    }
    const after = bought.minus(sold);
    if (after.lt(0)) {
      return reject("卖出数量超过当时持仓，无法从零持仓还原。");
    }
    effects.push({ side, before, after });
    if (after.isZero()) {
      if (expected === 1 && row.date !== closed.closeDate) {
        return reject("持仓在清仓日前已归零，不能将多段持仓合并。");
      }
      // At a flat position cumulative buys and sells are identical. Number
      // each segment against the original timeline, including partial sales.
      cycles.push({
        first: (cycles.at(-1)?.last ?? 0) + 1,
        last: effects.length,
        bought: bought.minus(settled),
        sold: sold.minus(settled),
      });
      settled = bought;
    }
  }
  if (!bought.eq(sold)) {
    return reject("清仓日仍有剩余持仓，无法核实本次清仓。");
  }
  if (cycles.length !== expected) {
    return reject("流水归零次数与汇总的清仓次数不一致，无法拆分持有期。");
  }
  return { ok: true as const, bought, sold, cycles, effects };
}

type CashFields = Pick<Transactions[number], "price" | "fee" | "amount">;

function tradeCash(row: CashFields, side: Side, quantity: Decimal) {
  const price = amount(row.price);
  const fee = amount(row.fee);
  const reported = amount(row.amount);
  if (!price?.gt(0)) {
    return "成交单价缺失、非正或超出支持范围。";
  }
  if (!fee?.gte(0)) {
    return "交易费用缺失、为负或超出支持范围。";
  }
  // The provider can report gross consideration or signed cash movement.
  // Rebuild cash once in both cases. entryCost has no verified basis here.
  const gross = price.mul(quantity);
  const cash = side === "买入" ? gross.plus(fee).neg() : gross.minus(fee);
  if (!(reported && (reported.abs().eq(gross) || reported.eq(cash)))) {
    return "流水金额与成交价、数量和费用无法核对。";
  }
  return { cash, fee };
}

export function thsSaleCash(row: CashFields & { quantity: string | null }) {
  const quantity = amount(row.quantity);
  if (!quantity?.gt(0)) {
    return "成交数量缺失、非正或超出支持范围。";
  }
  const priced = tradeCash(row, "卖出", quantity);
  return typeof priced === "string" ? priced : { ...priced, quantity };
}

function priceFill(
  row: Transactions[number],
  step: QuantityEffect,
  cost: Decimal
) {
  const { side, before, after } = step;
  const quantity = after.minus(before).abs();
  const priced = tradeCash(row, side, quantity);
  if (typeof priced === "string") {
    return priced;
  }
  const { cash, fee } = priced;
  if (side === "买入") {
    return { cash, fee, basis: cash.neg(), realized: null };
  }
  // Consume every remaining fraction of the cost on the final sale.
  const basis = after.isZero() ? cost : cost.mul(quantity).div(before);
  return { cash, fee, basis, realized: cash.minus(basis) };
}

function priceCycle(
  rows: Transactions,
  steps: QuantityEffect[],
  cycle: QuantityCycle,
  effects: Effect[]
): PricedCycle | string {
  let fees = new Money(0);
  let profit = new Money(0);
  let cost = new Money(0);
  for (let index = cycle.first - 1; index < cycle.last; index += 1) {
    const step = steps[index];
    const row = rows[index];
    if (!(row && step)) {
      return "流水与数量记录不对应。";
    }
    const fill = priceFill(row, step, cost);
    if (typeof fill === "string") {
      return fill;
    }
    const { basis, realized, cash, fee } = fill;
    effects.push({ ...step, basis, realized });
    cost = step.side === "买入" ? cost.plus(basis) : cost.minus(basis);
    fees = fees.plus(fee);
    // A flat round trip reconciles to cash without any allocation rounding.
    profit = profit.plus(cash);
  }
  return { ...cycle, fees, profit };
}

/** Call with a single verified account, market and uninterrupted period.
 * No inferred opening lot is allowed, even when the closing total matches. */
export function replayThsCycle(
  rows: Transactions,
  closed: Closed,
  currency: string | null
) {
  if (!thsCurrencyCode(currency)) {
    return reject("缺少明确币种，无法核对费用和盈亏。");
  }
  const trace = traceThsQuantity(rows, closed);
  if (!trace.ok) {
    return trace;
  }
  const reportedFees = amount(closed.fee);
  const reportedProfit = amount(closed.profit);
  if (!(reportedFees?.gte(0) && reportedProfit)) {
    return reject("清仓记录的总费用或盈亏缺失或无效。");
  }
  let fees = new Money(0);
  let profit = new Money(0);
  const effects: Effect[] = [];
  const cycles: PricedCycle[] = [];
  // Only the complete group has provider totals. Reconcile once, before
  // exposing any individual cycle or fill, without rounding the segments.
  for (const cycle of trace.cycles) {
    const priced = priceCycle(rows, trace.effects, cycle, effects);
    if (typeof priced === "string") {
      return reject(priced);
    }
    cycles.push(priced);
    fees = fees.plus(priced.fees);
    profit = profit.plus(priced.profit);
  }
  if (!sameCents(fees, reportedFees)) {
    return reject("逐笔费用合计与清仓总费用核对不一致。");
  }
  if (!sameCents(profit, reportedProfit)) {
    return reject("复算盈亏与清仓记录核对不一致。");
  }
  return { ...trace, cycles, fees, profit, effects };
}
