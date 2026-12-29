import {
  type StoredThsMonth,
  type ThsHistoryAccount,
  type TimingStatus,
  type TradePrice,
  type TradePriceKey,
  tradePriceKey,
  tradePriceKeySchema,
} from "@milo/contracts";
import { Money } from "./ths-attribution.js";
import { directoryUnit } from "./ths-currency.js";
import {
  analyzeThsHabits,
  type HabitAnalysis,
  type HabitTrade,
} from "./ths-habits.js";

interface Candidate {
  account: number;
  book: ThsHistoryAccount;
  date: string;
  key?: TradePriceKey;
  trades: HabitTrade[];
}
export interface TimingGroup {
  account: number;
  change?: string;
  date: string;
  kind: "timing";
  quote?: TradePrice;
  status: TimingStatus;
  trades: HabitTrade[];
  unspecifiedCurrency?: boolean;
}

const equity = /^(?:股票|普通股票|A股|港股|美股|stock|equity)$/iu;
const missing = /^(?:-+|未知|无|null|n\/a|unknown)$/iu;

function marketIndex(book: ThsHistoryAccount) {
  const result = new Map<string, string | null>();
  for (const day of book.attribution?.days ?? []) {
    for (const item of day.items ?? []) {
      const key = JSON.stringify([day.date, item.symbol]);
      const valid =
        !result.has(key) &&
        equity.test(item.type) &&
        !missing.test(item.market);
      result.set(key, valid ? item.market : null);
    }
  }
  return result;
}

// Never use a transaction's execution price or the day's P&L as a close.
// A match needs the same account and date in the ledger's security calendar.
function candidates(analysis: HabitAnalysis, months: StoredThsMonth[]) {
  const byMonth = new Map(months.map((m) => [m.month, m]));
  const index = new Map<ThsHistoryAccount, ReturnType<typeof marketIndex>>();
  const groups = new Map<string, Candidate>();
  for (const trade of analysis.trades) {
    if (trade.kind !== "stock") {
      continue;
    }
    const book = byMonth.get(trade.month)?.accounts[trade.sourceAccount - 1];
    if (book?.kind !== "stock") {
      throw new Error("Unexpected timing directory.");
    }
    const { date, symbol } = trade.row;
    const code = symbol?.trim();
    const usable = code && !missing.test(code);
    const id = JSON.stringify([
      trade.account,
      date,
      usable ? code : trade.entry,
    ]);
    const current = groups.get(id);
    if (current) {
      current.trades.push(trade);
      continue;
    }
    const group: Candidate = {
      account: trade.account,
      date,
      book,
      trades: [trade],
    };
    groups.set(id, group);
    if (!(usable && analysis.identified.has(trade))) {
      continue;
    }
    const markets = index.get(book) ?? marketIndex(book);
    index.set(book, markets);
    const market = markets.get(JSON.stringify([date, code]));
    const parsed = tradePriceKeySchema.safeParse({
      date,
      symbol: code,
      market,
    });
    if (parsed.success) {
      group.key = parsed.data;
    }
  }
  return [...groups.values()];
}
function mixed(group: Candidate) {
  const [first] = group.trades;
  return group.trades.some((t) => t.side !== first?.side);
}

export function priceTemplate(month: StoredThsMonth) {
  const analysis = analyzeThsHabits(month, [month], {
    start: `${month.month}-01`,
    end: month.through,
    rules: [],
  });
  if (typeof analysis === "string") {
    return analysis;
  }
  const result = new Map<string, TradePriceKey>();
  let skipped = 0;
  for (const group of candidates(analysis, [month])) {
    if (!group.key || mixed(group)) {
      skipped += 1;
      continue;
    }
    result.set(tradePriceKey(group.key), group.key);
  }
  return { keys: [...result.values()], skipped };
}

const mainland = /^(?:SH|SZ|BJ|SSE|SZSE|BSE|XSHG|XSHE|沪市|深市|北交所)$/u;
function conflict(book: ThsHistoryAccount, quote: TradePrice) {
  const unit = directoryUnit(book);
  const statement = book.statementCurrency?.trim().toUpperCase();
  return Boolean(
    (unit && unit !== quote.currency) ||
      (statement && statement !== quote.currency) ||
      (mainland.test(quote.market) && quote.currency !== "CNY")
  );
}

function classify(
  group: Candidate,
  quotes: Map<string, TradePrice>
): TimingGroup {
  const { key, account, date, trades, book } = group;
  const base = { kind: "timing", account, date, trades } as const;
  if (!key) {
    return { ...base, status: "identity" };
  }
  if (mixed(group)) {
    return { ...base, status: "mixed" };
  }
  const quote = quotes.get(tradePriceKey(key));
  if (!quote) {
    return { ...base, status: "missing" };
  }
  if (conflict(book, quote)) {
    return { ...base, status: "currency" };
  }
  const prior = new Money(quote.priorClose);
  const origin = new Money(quote.baseClose);
  const move = prior.minus(origin).times(100);
  const threshold = origin.times(3);
  let status: TimingStatus = "other";
  if (trades[0]?.side === "buy" && move.gte(threshold)) {
    status = "rise";
  }
  if (trades[0]?.side === "sell" && move.lte(threshold.negated())) {
    status = "fall";
  }
  return {
    ...base,
    quote,
    status,
    change: move.div(origin).toString(),
    unspecifiedCurrency: !(directoryUnit(book) || book.statementCurrency),
  };
}

const order: Record<TimingStatus, number> = {
  rise: 0,
  fall: 0,
  other: 1,
  mixed: 2,
  missing: 2,
  identity: 2,
  currency: 2,
};
export function analyzeTradeTiming(
  analysis: HabitAnalysis,
  months: StoredThsMonth[],
  rows: TradePrice[]
) {
  const quotes = new Map(rows.map((q) => [tradePriceKey(q), q]));
  const groups = candidates(analysis, months).map((g) => classify(g, quotes));
  // Stable sorting keeps the ledger's descending dates and account ordinals.
  return groups.sort((a, b) => order[a.status] - order[b.status]);
}
