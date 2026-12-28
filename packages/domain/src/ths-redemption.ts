import {
  isFundRedemption,
  isRedemptionPeriodValid,
  type RedemptionTerms,
  redemptionTermsSchema,
  type StoredThsMonth,
  type ThsHistoryAccount,
  thsMonthKey,
} from "@milo/contracts";
import { Decimal } from "decimal.js";
import { z } from "zod";
import { thsCurrencyCode } from "./ths-cycle.js";

interface Target {
  account: number;
  entry: number;
  month: string;
}
interface Purchase extends Target {
  date: string;
  shares: Decimal;
}
interface Lot extends Purchase {
  days: number;
  fee: Decimal;
  rate: Decimal;
}
interface Estimate {
  assumedCurrency: boolean;
  fee: Decimal;
  feeMatches: boolean | null;
  gross: Decimal;
  lots: Lot[];
  net: Decimal;
  netMatches: boolean | null;
  remaining: Decimal;
  shares: Decimal;
}
interface Source {
  account: number;
  book: ThsHistoryAccount;
  month: string;
  through: string;
}
type Fill = Purchase & { redemption: boolean };
interface History {
  confirmed: string;
  names: Set<string>;
  others: Set<string>;
  rows: Map<string, Fill>;
  symbol: string;
}

// Enough for exact share accumulation over 1,200 months and multiplication
// by the NAV and percentage. Round only each fee and the final gross amount.
const Money = Decimal.clone({
  precision: 448,
  rounding: Decimal.ROUND_HALF_UP,
});
const date = z.iso.date();
const dayMs = 86_400_000;
const numeric = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/iu;
const subscription = /^(?:基金)?申购(?:确认)?$/u;
const unknown = /^(?:-+|未知|无|null|n\/a|unknown)$/iu;
const missing = "缺少完整月报，请从确认期初为零份的月份同步到赎回确认日。";
const ambiguous = "同一基金的代码或名称存在冲突，无法核实申购批次。";
const shortage = "按期初零份和先进先出核对，赎回份额超过当时可用份额。";

function serial(month: string) {
  return Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7));
}

function endOfMonth(month: string) {
  const last = new Date(`${month}-01T00:00:00Z`);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  return last.toISOString().slice(0, 10);
}

function targetOf(months: StoredThsMonth[], target: Target) {
  const { account, entry, month } = target;
  const report = months.find((m) => m.month === month);
  const book = report?.accounts[account - 1];
  const row = book?.transactions[entry - 1];
  if (
    !(
      thsMonthKey.safeParse(month).success &&
      Number.isSafeInteger(account) &&
      Number.isSafeInteger(entry) &&
      account > 0 &&
      entry > 0 &&
      book?.kind === "fund" &&
      book.externalId.trim() &&
      row?.symbol?.trim() &&
      isFundRedemption(row.operation) &&
      date.safeParse(row.date).success &&
      row.date.startsWith(month)
    )
  ) {
    return "请指定基金账户中有基金代码和确认日期的一笔普通赎回。";
  }
  return { id: book.externalId, symbol: row.symbol, confirmed: row.date };
}

export function thsRedemptionCurrencyIssue(
  book: ThsHistoryAccount
): string | undefined {
  if (book.currency?.trim() && thsCurrencyCode(book.currency) !== "CNY") {
    return "账户币种无法识别或非人民币，暂不支持试算。";
  }
  if (
    book.statementCurrency &&
    thsCurrencyCode(book.statementCurrency) !== "CNY"
  ) {
    return "月报记录的币种无法识别或非人民币，暂不支持试算。请核对基金确认单。";
  }
}

function sources(
  months: StoredThsMonth[],
  first: string,
  id: string,
  confirmed: string
) {
  const count = serial(confirmed) - serial(first) + 1;
  if (count < 1 || count > 1200 || months.length !== count) {
    return missing;
  }
  const sorted = [...months].sort((a, b) => a.month.localeCompare(b.month));
  const books: Source[] = [];
  const currencies = new Set<string>();
  for (const [i, data] of sorted.entries()) {
    const { month, through, accounts } = data;
    if (
      !thsMonthKey.safeParse(month).success ||
      serial(month) !== serial(first) + i ||
      !date.safeParse(through).success ||
      !through.startsWith(month) ||
      through < (i === count - 1 ? confirmed : endOfMonth(month))
    ) {
      return missing;
    }
    const index = accounts.findIndex((a) => a.externalId === id);
    const book = accounts[index];
    if (
      book?.kind !== "fund" ||
      accounts.some((a, n) => n !== index && a.externalId === id)
    ) {
      return `${month} 未找到唯一对应的原基金账户，无法拼接流水。`;
    }
    const issue = thsRedemptionCurrencyIssue(book);
    if (issue) {
      return `${month} ${issue}`;
    }
    currencies.add(book.currency?.trim() ? "CNY" : "");
    books.push({ book, month, through, account: index + 1 });
  }
  if (currencies.size !== 1) {
    return "部分月份缺少账户币种，无法确认币种一致。";
  }
  return { books, assumedCurrency: currencies.has("") };
}

function quantity(raw: string | null, redemption: boolean) {
  if (!(raw && raw.length <= 80 && numeric.test(raw))) {
    return;
  }
  if (Math.abs(Number(raw.toLowerCase().split("e")[1] ?? 0)) > 144) {
    return;
  }
  const value = new Money(raw);
  if (value.isFinite() && Math.abs(value.e) <= 60) {
    return redemption ? value.abs() : value;
  }
}

function record(
  history: History,
  { month, account, through }: Source,
  entry: number,
  row: ThsHistoryAccount["transactions"][number]
) {
  const day = row.date;
  if (
    !(date.safeParse(day).success && day.startsWith(month)) ||
    day > through
  ) {
    return "确认日期无效或超出原月报范围。";
  }
  if (day > history.confirmed) {
    return;
  }
  if (!row.symbol?.trim() || unknown.test(row.symbol.trim())) {
    return "确认流水存在缺少基金代码的记录，无法核对完整份额。";
  }
  const selected = row.symbol === history.symbol;
  if (row.name) {
    (selected ? history.names : history.others).add(row.name);
  }
  if (!selected) {
    return;
  }
  if (history.rows.has(day)) {
    return "同一基金同日多笔，缺少确认顺序，无法按先进先出匹配。";
  }
  const redemption = isFundRedemption(row.operation);
  if (!(redemption || subscription.test(row.operation))) {
    return "同一基金存在普通申购、赎回以外的操作，无法核实批次。";
  }
  const shares = quantity(row.quantity, redemption);
  if (!shares?.gt(0)) {
    return "申购或赎回的确认份额缺失、无效或超出支持范围。";
  }
  history.rows.set(day, {
    month,
    account,
    entry,
    date: day,
    shares,
    redemption,
  });
}

// Only the market and product fields establish the instrument. An ordinary
// feeder fund can have "ETF" in its display name. Absent fields on legacy
// statements still require the user's explicit OTC confirmation.
const otcMarket = /^(?:OTC|场外|场外基金)$/iu;
const ordinaryFund = /^(?:fund|基金|开放式基金|(?:普通)?场外基金)$/iu;
const unsupported =
  "账本中的市场或品种与普通场外基金的试算条件不符，请按基金确认单核对费用和到账金额。";

export function thsRedemptionInstrumentIssue(
  book: ThsHistoryAccount,
  through: string,
  symbol: string | null,
  confirmed: string
) {
  if (!symbol?.trim() || unknown.test(symbol.trim())) {
    return "确认流水缺少基金代码，无法核对申购批次。";
  }
  const calendar = book.attribution;
  if (!calendar) {
    return;
  }
  const conflicts = (item: (typeof calendar.items)[number]) =>
    item.symbol === symbol &&
    !(
      (unknown.test(item.market) || otcMarket.test(item.market)) &&
      (unknown.test(item.type) || ordinaryFund.test(item.type))
    );
  // A full-month summary can include a different security after redemption.
  // Check earlier daily evidence even on days without subscriptions.
  if (
    (through <= confirmed && calendar.items.some(conflicts)) ||
    calendar.days.some(
      (day) => day.date <= confirmed && day.items?.some(conflicts)
    )
  ) {
    return unsupported;
  }
}

function fills(books: Source[], symbol: string, confirmed: string) {
  const history: History = {
    rows: new Map(),
    names: new Set(),
    others: new Set(),
    symbol,
    confirmed,
  };
  for (const source of books) {
    const conflict = thsRedemptionInstrumentIssue(
      source.book,
      source.through,
      symbol,
      confirmed
    );
    if (conflict) {
      return conflict;
    }
    for (const [index, row] of source.book.transactions.entries()) {
      const issue = record(history, source, index + 1, row);
      if (issue) {
        return issue;
      }
    }
  }
  const { names, others, rows } = history;
  if (names.size > 1 || [...names].some((name) => others.has(name))) {
    return ambiguous;
  }
  return [...rows.values()].sort((a, b) => a.date.localeCompare(b.date));
}

function matchPurchases(rows: Fill[], confirmed: string) {
  const purchases: Purchase[] = [];
  let head = 0;
  let remaining = new Money(0);
  for (const { redemption, ...row } of rows) {
    if (!redemption) {
      purchases.push(row);
      remaining = remaining.plus(row.shares);
      continue;
    }
    remaining = remaining.minus(row.shares);
    if (remaining.lt(0)) {
      return shortage;
    }
    let needed = row.shares;
    const matched: Purchase[] = [];
    while (needed.gt(0)) {
      const lot = purchases[head];
      if (!lot) {
        return shortage;
      }
      const shares = Money.min(lot.shares, needed);
      if (row.date === confirmed) {
        matched.push({ ...lot, shares });
      }
      lot.shares = lot.shares.minus(shares);
      needed = needed.minus(shares);
      if (lot.shares.isZero()) {
        head += 1;
      }
    }
    if (row.date === confirmed) {
      return { matched, remaining, shares: row.shares };
    }
  }
  return "未能从月报还原本次赎回。";
}

function estimate(
  selected: Exclude<ReturnType<typeof matchPurchases>, string>,
  terms: RedemptionTerms,
  confirmed: string,
  assumedCurrency: boolean
): Estimate | string {
  const { navDate } = terms;
  const tiers = [...terms.tiers].reverse();
  const nav = new Money(terms.nav);
  const { shares, remaining, matched } = selected;
  const lots: Lot[] = [];
  let fee = new Money(0);
  for (const lot of matched) {
    if (lot.date > navDate) {
      return "净值日早于本次匹配的申购确认日。";
    }
    const days = (Date.parse(confirmed) - Date.parse(lot.date)) / dayMs;
    const tier = tiers.find((t) => t.days <= days);
    if (!tier) {
      return "费率表无法覆盖本次申购批次的持有天数。";
    }
    const rate = new Money(tier.rate);
    const charge = lot.shares.mul(nav).mul(rate).div(100).toDecimalPlaces(2);
    fee = fee.plus(charge);
    lots.push({ ...lot, days, rate, fee: charge });
  }
  const gross = shares.mul(nav).toDecimalPlaces(2);
  const net = gross.minus(fee);
  if (!net.isFinite() || net.lt(0)) {
    return "试算金额异常，请核对净值、份额和费率。";
  }
  return {
    lots,
    shares,
    gross,
    fee,
    net,
    remaining,
    assumedCurrency,
    feeMatches: terms.fee === undefined ? null : fee.eq(terms.fee),
    netMatches: terms.net === undefined ? null : net.eq(terms.net),
  };
}

/** The user confirms zero opening shares and ordinary FIFO redemption.
 * THS transAmount has no verified fee/net semantics. Only the user's own
 * receipt can be compared with the estimate. */
export function analyzeThsRedemption(
  months: StoredThsMonth[],
  target: Target,
  terms: RedemptionTerms
): Estimate | string {
  const parsed = redemptionTermsSchema.safeParse(terms);
  if (!parsed.success) {
    return "补充凭证中的日期、单位净值、费率表或实收金额无效。";
  }
  const chosen = targetOf(months, target);
  if (typeof chosen === "string") {
    return chosen;
  }
  const { id, symbol, confirmed } = chosen;
  if (!isRedemptionPeriodValid(parsed.data, confirmed)) {
    return "起始月和净值日不能晚于赎回确认日，费率表须同时覆盖净值日和赎回确认日。";
  }
  const source = sources(months, parsed.data.startMonth, id, confirmed);
  if (typeof source === "string") {
    return source;
  }
  const history = fills(source.books, symbol, confirmed);
  if (typeof history === "string") {
    return history;
  }
  const selected = matchPurchases(history, confirmed);
  if (typeof selected === "string") {
    return selected;
  }
  return estimate(selected, parsed.data, confirmed, source.assumedCurrency);
}
