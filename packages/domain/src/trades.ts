import { LedgerCsvError, type TradeEntry } from "@milo/contracts";
import { Decimal } from "decimal.js";

const Money = Decimal.clone({ precision: 64 });
const zero = new Money(0);

interface Position {
  cost: Decimal;
  mark?: TradeEntry;
  quantity: Decimal;
}

export interface TradeEffect {
  after: Decimal;
  before: Decimal;
  cash: Decimal;
  costAfter: Decimal;
  costBefore: Decimal;
  dividend: Decimal;
  entry: TradeEntry;
  realized: Decimal;
  transfer: Decimal;
}

function key(row: TradeEntry) {
  return JSON.stringify([row.currency, row.account, row.symbol]);
}

function emptyPosition(): Position {
  return { quantity: zero, cost: zero };
}

function apply(position: Position, entry: TradeEntry): TradeEffect {
  const { quantity: before, cost: costBefore } = position;
  const quantity = new Money(entry.quantity || 0);
  const price = new Money(entry.price);
  const amount = quantity.mul(price);
  const fees = new Money(entry.fee);
  let realized = zero;
  let dividend = zero;
  let transfer = zero;
  let cash = zero;

  switch (entry.side) {
    case "买入":
      cash = amount.plus(fees).neg();
      position.quantity = before.plus(quantity);
      position.cost = costBefore.minus(cash);
      break;
    case "卖出": {
      if (quantity.gt(before)) {
        throw new LedgerCsvError(
          `流水 #${entry.id} 卖出超过当时持仓，请补齐此前买入记录。暂不支持做空。`
        );
      }
      const basis = before.eq(quantity)
        ? costBefore
        : costBefore.mul(quantity).div(before);
      cash = amount.minus(fees);
      realized = cash.minus(basis);
      position.quantity = before.minus(quantity);
      position.cost = costBefore.minus(basis);
      break;
    }
    case "分红":
      dividend = price.minus(fees);
      cash = dividend;
      break;
    case "转入":
    case "转出":
      transfer = entry.side === "转入" ? price : price.neg();
      cash = transfer;
      break;
    case "估值":
      if (position.mark?.date === entry.date) {
        throw new LedgerCsvError(
          `流水 #${entry.id} 重复估值，每个账户、代码和币种每天只保留一条收盘价。`
        );
      }
      position.mark = entry;
      break;
    default:
      throw new LedgerCsvError("无法识别交易类型。");
  }
  return {
    entry,
    before,
    after: position.quantity,
    costBefore,
    costAfter: position.cost,
    realized,
    dividend,
    transfer,
    cash,
  };
}

// Compute every entry in order, even if a later report starts mid-position.
export function replayTrades(entries: readonly TradeEntry[]) {
  const positions = new Map<string, Position>();
  return entries.map((entry) => {
    const id = key(entry);
    const position = positions.get(id) ?? emptyPosition();
    positions.set(id, position);
    return apply(position, entry);
  });
}

export interface ReviewWindow {
  account?: string | undefined;
  end: string;
  start: string;
  symbol?: string | undefined;
}

export function dayBefore(date: string) {
  const d = new Date(date);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

function floating(position: Position, date: string) {
  if (position.quantity.isZero()) {
    return zero;
  }
  if (position.mark?.date !== date) {
    return null;
  }
  return position.quantity.mul(position.mark.price).minus(position.cost);
}

function createLine(entry: TradeEntry) {
  return {
    account: entry.account,
    currency: entry.currency,
    symbol: entry.symbol,
    name: entry.name,
    open: emptyPosition(),
    close: emptyPosition(),
    realized: zero,
    dividend: zero,
    fees: zero,
    ids: [] as string[],
  };
}

function currencyBook(currency: string) {
  return {
    currency,
    netTransfer: zero,
    trades: [] as TradeEffect[],
    lines: new Map<string, ReturnType<typeof createLine>>(),
  };
}

function record(
  book: ReturnType<typeof currencyBook>,
  effect: TradeEffect,
  start: string
) {
  const { entry } = effect;
  const inPeriod = entry.date >= start;
  if (inPeriod) {
    book.netTransfer = book.netTransfer.plus(effect.transfer);
    book.trades.push(effect);
  }
  if (!entry.symbol) {
    return;
  }
  const id = key(entry);
  const line = book.lines.get(id) ?? createLine(entry);
  line.name = entry.name || line.name;
  book.lines.set(id, line);
  line.close.quantity = effect.after;
  line.close.cost = effect.costAfter;
  if (entry.side === "估值") {
    line.close.mark = entry;
  }
  if (inPeriod) {
    line.realized = line.realized.plus(effect.realized);
    line.dividend = line.dividend.plus(effect.dividend);
    line.fees = line.fees.plus(entry.fee);
    line.ids.push(entry.id);
  } else {
    line.open = { ...line.close };
  }
}

function summarize(
  book: ReturnType<typeof currencyBook>,
  window: ReviewWindow
) {
  let realized = zero;
  let dividends = zero;
  let fees = zero;
  let total = zero;
  const lines = [...book.lines.values()]
    .filter((line) => line.ids.length || !line.open.quantity.isZero())
    .map((line) => {
      const openFloat = floating(line.open, dayBefore(window.start));
      const closeFloat = floating(line.close, window.end);
      // A quantity times a price has at most 20 decimal places. Only round
      // the report after every moving-cost allocation has been applied.
      const realizedLine = line.realized.toDecimalPlaces(20);
      const settled = realizedLine.plus(line.dividend);
      const profit =
        openFloat && closeFloat
          ? line.realized
              .plus(line.dividend)
              .plus(closeFloat)
              .minus(openFloat)
              .toDecimalPlaces(20)
          : null;
      realized = realized.plus(realizedLine);
      dividends = dividends.plus(line.dividend);
      fees = fees.plus(line.fees);
      total = total.plus(profit ?? zero);
      return {
        ...line,
        realized: realizedLine,
        openFloat,
        closeFloat,
        settled,
        profit,
      };
    });
  const complete = lines.every((line) => line.profit !== null);
  lines.sort((a, b) =>
    (complete ? (b.profit ?? zero) : b.settled).comparedTo(
      complete ? (a.profit ?? zero) : a.settled
    )
  );
  return {
    currency: book.currency,
    netTransfer: book.netTransfer,
    trades: book.trades,
    lines,
    realized,
    dividends,
    fees,
    profit: complete ? total : null,
  };
}

export function attributeTrades(
  effects: readonly TradeEffect[],
  window: ReviewWindow
) {
  const books = new Map<string, ReturnType<typeof currencyBook>>();
  for (const effect of effects) {
    const { entry } = effect;
    if (
      entry.date > window.end ||
      (window.account && window.account !== entry.account) ||
      (window.symbol && entry.symbol !== window.symbol)
    ) {
      continue;
    }
    const book = books.get(entry.currency) ?? currencyBook(entry.currency);
    books.set(entry.currency, book);
    record(book, effect, window.start);
  }
  return [...books.values()]
    .map((book) => summarize(book, window))
    .filter((book) => book.lines.length || book.trades.length);
}
