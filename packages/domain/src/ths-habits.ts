import type { StoredThsMonth, ThsHistoryAccount } from "@milo/contracts";
import { z } from "zod";
import { money } from "./ths-attribution.js";
import { thsTradeSide } from "./ths-cycle.js";

export interface HabitTrade {
  account: number;
  entry: number;
  kind: ThsHistoryAccount["kind"];
  month: string;
  row: ThsHistoryAccount["transactions"][number];
  side: "buy" | "sell";
  sourceAccount: number;
}

export interface HabitGroup {
  account?: number;
  breaches: number[];
  key: string;
  kind: "day" | "repeat" | "both" | "month";
  name?: string;
  symbol?: string;
  trades: HabitTrade[];
}

export interface HabitAnalysis {
  both: HabitGroup[];
  checked: number[];
  days: HabitGroup[];
  deviations: HabitGroup[];
  excluded: number;
  identified: number;
  repeated: HabitGroup[];
  skipped: number[];
  style: HabitGroup[];
  trades: HabitTrade[];
  warnings: string[];
}

interface Options {
  account?: number | undefined;
  end: string;
  rules: string[];
  start: string;
}
type Rule = { kind: "day" | "month"; limit: number } | { kind: "both" };
type Source = Pick<HabitTrade, "month" | "account" | "sourceAccount"> & {
  book: ThsHistoryAccount;
};

const fullWidth = /[０-９　]/gu;
const cap =
  /^ *(?<period>每天|每日|每月|每个月) *交易 *不超过 *(?<limit>[1-9]\d{0,15}) *笔 *。? *$/u;
const oneWay = /^ *同一证券同日不双向交易 *。? *$/u;

export function habitRule(value: string): Rule | null {
  const text = value.replace(fullWidth, (char) => char.normalize("NFKC"));
  if (oneWay.test(text)) {
    return { kind: "both" };
  }
  const match = cap.exec(text)?.groups;
  const limit = Number(match?.limit);
  if (!(match?.period && Number.isSafeInteger(limit))) {
    return null;
  }
  return { kind: match.period.endsWith("月") ? "month" : "day", limit };
}

const date = z.iso.date();
const directoryIssue = "月报账户目录缺失或重复，无法核实交易范围。";
const mismatch =
  "各月账户或账户类型不一致，无法合计全部账户。请指定各月均有的账户。";
const coverageIssue = "请先同步覆盖所选区间的完整月报，再核对交易习惯。";

function endOfMonth(month: string) {
  const day = new Date(`${month}-01T00:00:00Z`);
  day.setUTCMonth(day.getUTCMonth() + 1, 0);
  return day.toISOString().slice(0, 10);
}

function directoryMap(data: StoredThsMonth) {
  const books = new Map<string, { book: ThsHistoryAccount; ordinal: number }>();
  for (const [i, book] of data.accounts.entries()) {
    if (!book.externalId.trim() || books.has(book.externalId)) {
      return null;
    }
    books.set(book.externalId, { book, ordinal: i + 1 });
  }
  return books.size ? books : null;
}

function coverage(months: StoredThsMonth[], { start, end }: Options) {
  if (
    !(date.safeParse(start).success && date.safeParse(end).success) ||
    start > end
  ) {
    return "请选择有效的起止日期。";
  }
  const next = new Date(start);
  next.setUTCDate(1);
  for (const month of months) {
    if (
      month.month !== next.toISOString().slice(0, 7) ||
      month.month > end.slice(0, 7)
    ) {
      return coverageIssue;
    }
    const through =
      month.month === end.slice(0, 7) ? end : endOfMonth(month.month);
    if (
      !(
        date.safeParse(month.through).success &&
        month.through.startsWith(month.month)
      ) ||
      month.through < through
    ) {
      return coverageIssue;
    }
    next.setUTCMonth(next.getUTCMonth() + 1);
  }
  return months.at(-1)?.month === end.slice(0, 7) ? null : coverageIssue;
}

function sources(
  directory: StoredThsMonth,
  months: StoredThsMonth[],
  account: number | undefined
) {
  const anchors = directoryMap(directory);
  if (!anchors) {
    return directoryIssue;
  }
  if (
    account !== undefined &&
    (!Number.isSafeInteger(account) || account < 1 || account > anchors.size)
  ) {
    return "请指定有效的账户序号。";
  }
  const selected = [...anchors].filter(
    ([, anchor]) => !account || anchor.ordinal === account
  );
  const changed = account
    ? "部分月份缺少所选账户或账户类型已变，无法核对交易习惯。"
    : mismatch;
  const result: Source[] = [];
  for (const month of months) {
    const entries = directoryMap(month);
    if (!entries) {
      return directoryIssue;
    }
    if (!account && entries.size !== anchors.size) {
      return mismatch;
    }
    for (const [id, anchor] of selected) {
      const current = entries.get(id);
      if (!current || current.book.kind !== anchor.book.kind) {
        return changed;
      }
      result.push({
        book: current.book,
        account: anchor.ordinal,
        sourceAccount: current.ordinal,
        month: month.month,
      });
    }
  }
  return result;
}

const fund = /^(?:基金)?(?<side>申购|赎回|买入|卖出)(?:确认|成交)?$/u;
const number = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/iu;
const missing = /^(?:-+|未知|无|null|n\/a|unknown)$/iu;
function sideOf(
  kind: ThsHistoryAccount["kind"],
  row: HabitTrade["row"]
): HabitTrade["side"] | undefined {
  const action =
    kind === "stock"
      ? thsTradeSide(row.operation)
      : fund.exec(row.operation)?.groups?.side;
  if (!(action && (row.symbol?.trim() || row.name?.trim()))) {
    return;
  }
  // Some subscriptions only report the confirmed cash amount. Its sign
  // does not identify the side of a trade.
  const raw = row.quantity ?? row.amount;
  const value = raw && raw.length <= 80 && number.test(raw) ? money(raw) : null;
  if (!value || (row.quantity === null ? value.isZero() : !value.gt(0))) {
    return;
  }
  return action === "买入" || action === "申购" ? "buy" : "sell";
}

function collect(
  books: Source[],
  { start, end }: Options,
  warnings: Set<string>
) {
  const trades: HabitTrade[] = [];
  let excluded = 0;
  for (const { account, sourceAccount, month, book } of books) {
    if (book.kind === "stock" && book.profitUnavailable) {
      warnings.add("部分股票账户只返回区间外的净值点，无法确认当月交易覆盖。");
    }
    for (const [index, row] of book.transactions.entries()) {
      if (!(date.safeParse(row.date).success && row.date.startsWith(month))) {
        return "流水日期无效或超出月报范围，请重新同步后核对。";
      }
      if (row.date < start || row.date > end) {
        continue;
      }
      const side = sideOf(book.kind, row);
      if (!side) {
        excluded += 1;
        continue;
      }
      trades.push({
        account,
        sourceAccount,
        kind: book.kind,
        month,
        entry: index + 1,
        row,
        side,
      });
    }
  }
  if (excluded) {
    warnings.add(
      "已排除非交易流水及无法确认的操作，笔数仅涵盖可识别的买卖和申赎。"
    );
  }
  if (!trades.length) {
    warnings.add("区间内没有可核对的交易，无法判断是否符合原则。");
  }
  // Original ordinals break ties for display only, never for execution order.
  trades.sort(
    (a, b) =>
      b.row.date.localeCompare(a.row.date) ||
      a.account - b.account ||
      a.entry - b.entry
  );
  return { trades, excluded };
}

function periods(trades: HabitTrade[], kind: "day" | "month") {
  const groups = new Map<string, HabitGroup>();
  for (const trade of trades) {
    const key = kind === "day" ? trade.row.date : trade.month;
    const group: HabitGroup = groups.get(key) ?? {
      kind,
      key,
      trades: [],
      breaches: [],
    };
    group.trades.push(trade);
    groups.set(key, group);
  }
  return [...groups.values()];
}

interface Security {
  account: number;
  markets: Set<string>;
  names: Set<string>;
  symbol: string;
  trades: HabitTrade[];
}
const identity = (account: number, symbol: string) =>
  JSON.stringify([account, symbol]);

function securities(
  trades: HabitTrade[],
  books: Source[],
  { start, end }: Options,
  warnings: Set<string>
) {
  const candidates = new Map<string, Security>();
  for (const trade of trades) {
    const symbol = trade.row.symbol?.trim();
    if (!symbol || missing.test(symbol)) {
      warnings.add(
        "部分交易缺少代码，仅计入交易笔数，未核对重复或同日双向交易。"
      );
      continue;
    }
    const { account } = trade;
    const id = identity(account, symbol);
    const item: Security = candidates.get(id) ?? {
      account,
      symbol,
      names: new Set(),
      markets: new Set(),
      trades: [],
    };
    const name = trade.row.name?.trim();
    if (name) {
      item.names.add(name);
    }
    item.trades.push(trade);
    candidates.set(id, item);
  }
  // Calendar names may be abbreviated. Only the market and type can
  // disambiguate the monthly transactions, which don't carry those fields.
  for (const { book, account } of books) {
    const calendar = book.attribution;
    if (!calendar) {
      continue;
    }
    const record = (item: (typeof calendar.items)[number]) => {
      candidates
        .get(identity(account, item.symbol))
        ?.markets.add(JSON.stringify([item.market, item.type]));
    };
    calendar.items.forEach(record);
    for (const day of calendar.days) {
      if (day.date >= start && day.date <= end) {
        day.items?.forEach(record);
      }
    }
  }
  return [...candidates.values()].filter((item) => {
    if (item.names.size > 1 || item.markets.size > 1) {
      warnings.add(
        "同一账户的同码记录存在名称、市场或品种冲突，仅计入交易笔数。"
      );
      return false;
    }
    return true;
  });
}

function patterns(items: Security[]) {
  const frequent: { days: number; group: HabitGroup }[] = [];
  const both: HabitGroup[] = [];
  for (const { account, symbol, names, trades } of items) {
    const [name] = names;
    const fields = { account, symbol, ...(name ? { name } : {}) };
    const days = periods(trades, "day");
    if (days.length >= 2) {
      frequent.push({
        days: days.length,
        group: { ...fields, kind: "repeat", key: symbol, trades, breaches: [] },
      });
    }
    for (const day of days) {
      if (
        day.trades.some((t) => t.side === "buy") &&
        day.trades.some((t) => t.side === "sell")
      ) {
        both.push({ ...day, ...fields, kind: "both" });
      }
    }
  }
  frequent.sort(
    (a, b) => b.days - a.days || b.group.trades.length - a.group.trades.length
  );
  both.sort((a, b) => b.key.localeCompare(a.key));
  return { repeated: frequent.map((item) => item.group), both };
}

function compareRules(
  options: Options,
  groups: { day: HabitGroup[]; month: HabitGroup[]; both: HabitGroup[] },
  identifiable: boolean,
  warnings: Set<string>
) {
  const checked: number[] = [];
  const skipped: number[] = [];
  const { start, end, rules, account } = options;
  const partial = !start.endsWith("-01") || end !== endOfMonth(end.slice(0, 7));
  const fullMonth = groups.month.some(
    (group) => `${group.key}-01` >= start && endOfMonth(group.key) <= end
  );
  for (const [i, text] of rules.entries()) {
    const rule = habitRule(text);
    const ordinal = i + 1;
    if (!rule) {
      skipped.push(ordinal);
      continue;
    }
    if (rule.kind !== "both" && account !== undefined) {
      warnings.add("已选单个账户，未核对按全部账户合计的每日或每月笔数上限。");
      skipped.push(ordinal);
      continue;
    }
    const hits = groups[rule.kind].filter(
      (group) => rule.kind === "both" || group.trades.length > rule.limit
    );
    if (rule.kind === "month" && partial) {
      warnings.add(
        "部分月份仅覆盖所选日期，只能确认已超出的笔数，无法据此判断整月符合上限。"
      );
    }
    if (
      !groups.day.length ||
      (rule.kind === "both" && !identifiable) ||
      (rule.kind === "month" && !fullMonth && !hits.length)
    ) {
      skipped.push(ordinal);
      continue;
    }
    checked.push(ordinal);
    for (const group of hits) {
      group.breaches.push(ordinal);
    }
  }
  const deviations = [...groups.day, ...groups.month, ...groups.both].filter(
    (g) => g.breaches.length
  );
  deviations.sort((a, b) =>
    (b.trades[0]?.row.date ?? "").localeCompare(a.trades[0]?.row.date ?? "")
  );
  return { checked, skipped, deviations };
}

/** Compare recorded activity with the supplied current rules. No historical
 * rule version, order of fills within a day or trading intent is inferred. */
export function analyzeThsHabits(
  directory: StoredThsMonth,
  months: StoredThsMonth[],
  options: Options
): HabitAnalysis | string {
  const issue = coverage(months, options);
  if (issue) {
    return issue;
  }
  const books = sources(directory, months, options.account);
  if (typeof books === "string") {
    return books;
  }
  const warnings = new Set<string>();
  const rows = collect(books, options, warnings);
  if (typeof rows === "string") {
    return rows;
  }
  const days = periods(rows.trades, "day").sort(
    (a, b) => b.trades.length - a.trades.length || b.key.localeCompare(a.key)
  );
  const items = securities(rows.trades, books, options, warnings);
  const { repeated, both } = patterns(items);
  const style = periods(rows.trades, "month");
  const comparison = compareRules(
    options,
    { day: days, month: style, both },
    items.length > 0,
    warnings
  );
  return {
    ...rows,
    days,
    repeated,
    both,
    style,
    identified: items.reduce((sum, item) => sum + item.trades.length, 0),
    ...comparison,
    warnings: [...warnings],
  };
}
