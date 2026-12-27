import type {
  ChatResponse,
  ReviewScope,
  StoredThsMonth,
  ThsHistoryAccount,
} from "@milo/contracts";
import { attributeThsPeriod } from "@milo/domain";
import type { Period } from "./review-period.js";
import {
  type ContributionGroup,
  contributionMatches,
  itemMatches,
  rankGroup,
  renderGroups,
} from "./ths-contribution.js";
import {
  endDay,
  type ReadThsRange,
  rangeMonths,
} from "./ths-cycle-evidence.js";
import { parseThsPeriod } from "./ths-period.js";
import {
  inheritsPeriod,
  nextPage,
  periodSelection,
  readAccount,
} from "./ths-review.js";

type Scope = Extract<ReviewScope, { kind: "ths" }>;
type Snapshot = NonNullable<Scope["period"]>;
export interface PeriodTurn {
  data: StoredThsMonth;
  dateLikeNames?: readonly string[];
  prior: Scope | undefined;
  readRange: ReadThsRange | undefined;
  signal: AbortSignal;
  today: string;
}

const monthlyView =
  /清仓|流水|平仓|交易|成交|手续费|买入|卖出|卖掉|买卖|申购|赎回|转入|转出|资产变动|资金|现金|分红|日历|每日|每天|逐日|按日|净值|单笔|这笔|那笔|备注|#|费用/u;
const resetMonth = /所选月|选中月|当月|该月|月报|月度/u;
const complexPeriod =
  /上上|上一|以来|到|至|[~～—–]|\d{4}[-/]\d{1,2}[-/]\d{1,2}/u;
const nameMonth = /上个?月|这个?月|本月|\d{1,2}月(?!\d)|\d{4}-\d{2}(?!-|\d)/u;
const onlyFollow =
  /^(?:那|再看|换成|看看|改成|呢|如何|怎么样|[？?，。！!\s])*$/u;
const currency = /^[A-Z]{3}$/iu;
const stale = "相关月报已更新，请重新指定日期和查询范围。";
const monthLimit = 1200;

function sameRange(a: Period, b: Period) {
  return a.start === b.start && a.end === b.end;
}

export async function readPeriodHistory(
  turn: PeriodTurn,
  range: Period,
  expected?: Snapshot
) {
  const { data, readRange, signal } = turn;
  const first = range.start.slice(0, 7);
  const last = range.end.slice(0, 7);
  const keys = rangeMonths(first, last);
  if (keys.length > monthLimit) {
    return "查询跨度过长，请缩短日期范围。";
  }
  const months =
    first === data.month && first === last
      ? [data]
      : ((await readRange?.(first, last)) ?? []);
  signal.throwIfAborted();
  const saved = new Map(months.map((m) => [m.month, m]));
  if (months.length !== saved.size) {
    return "同一月份存在重复月报，请重新同步后查询。";
  }
  if (
    data.month >= first &&
    data.month <= last &&
    saved.get(data.month)?.revision !== data.revision
  ) {
    return stale;
  }
  if (
    expected &&
    keys.some((key, i) => saved.get(key)?.revision !== expected.versions[i])
  ) {
    return stale;
  }
  const missing = keys.filter((key) => {
    const through = saved.get(key)?.through;
    return !through || through < (key === last ? range.end : endDay(key));
  });
  if (missing.length) {
    const list = missing.slice(0, 12).join("、");
    return `缺少完整月报（${list}${missing.length > 12 ? " 等" : ""}）。请在「本机复盘」中按月同步，再查询 ${range.start} 至 ${range.end}。`;
  }
  return keys.flatMap((key) => saved.get(key) ?? []);
}

// Keep the selected month's account numbers stable. Historical accounts not
// present in its directory follow them and have a period-specific number.
export function periodDirectory(
  data: StoredThsMonth,
  months: StoredThsMonth[],
  range: Period,
  ...others: Period[]
) {
  const within = (date: string) =>
    (date >= range.start && date <= range.end) ||
    others.some((other) => date >= other.start && date <= other.end);
  const ordered = new Map(
    data.accounts.map((account) => [account.externalId, account])
  );
  const sources = new Map<string, ThsHistoryAccount[]>();
  for (const month of months) {
    for (const account of month.accounts) {
      const id = account.externalId;
      ordered.set(id, account);
      const books = sources.get(id) ?? [];
      books.push(account);
      sources.set(id, books);
    }
  }
  // This index is used only for name resolution and ambiguity checks. All
  // arithmetic reads the original per-month books from sources.
  const accounts = [...ordered.values()].map((book) => {
    const books = sources.get(book.externalId) ?? [];
    const items = books.flatMap((b) => {
      const days = b.attribution?.days.filter((d) => within(d.date)) ?? [];
      // For legacy reports retain the monthly identifiers only to explain
      // why the selected security needs a new import. Never sum these values.
      if (days.some((d) => !d.items)) {
        return b.attribution?.items ?? [];
      }
      return days.flatMap((d) => d.items ?? []);
    });
    return {
      ...book,
      transactions: books.flatMap((b) =>
        b.transactions.filter((r) => within(r.date))
      ),
      cleared: books.flatMap(
        (b) => b.cleared?.filter((r) => within(r.closeDate)) ?? []
      ),
      attribution: { days: [], items, total: null },
    };
  });
  return { lookup: { ...data, accounts }, sources };
}

function periodGroup(
  books: ThsHistoryAccount[],
  account: ThsHistoryAccount,
  index: number,
  scope: Scope,
  range: Snapshot
): ContributionGroup {
  const unit =
    account.currency && currency.test(account.currency)
      ? account.currency.toUpperCase()
      : "币种未知";
  const kind = account.kind === "stock" ? "股票" : "基金";
  const result = attributeThsPeriod(books, range.start, range.end);
  const cutoff =
    result.lastDay && range.start !== range.end
      ? ` · 共 ${result.days} 天有记录，最近一天为 ${result.lastDay}`
      : "";
  const group: ContributionGroup = {
    currency: `账户 ${index} · ${unit}`,
    header: `账户 ${index}（${kind} · ${unit}）${cutoff}`,
    note: result.note,
    lines: [],
  };
  return result.report ? rankGroup(group, result.report, scope) : group;
}

type Directory = ReturnType<typeof periodDirectory>;

// An ordinal in a date-switching follow-up refers to the last visible
// directory. Do not silently assign a historical account number to a new ID.
function periodContext(
  prior: Scope | undefined,
  previous: Directory,
  current: Directory,
  text: string
): Scope | string | undefined {
  if (!prior) {
    return;
  }
  const parsed = readAccount(text, current.lookup);
  if (typeof parsed === "string") {
    return parsed;
  }
  const { explicit } = parsed;
  if (
    explicit &&
    previous !== current &&
    previous.lookup.accounts[explicit - 1]?.externalId !==
      current.lookup.accounts[explicit - 1]?.externalId
  ) {
    return "切换区间后账户序号发生变化。请先查询新区间的全部账户，再按序号选择。";
  }
  if (!inheritsPeriod(text, prior)) {
    return;
  }
  if (!prior.account || explicit) {
    return prior;
  }
  const anchor = previous.lookup.accounts[prior.account - 1];
  const index = current.lookup.accounts.findIndex(
    (a) => a.externalId === anchor?.externalId && a.kind === anchor.kind
  );
  if (index < 0) {
    return "新区间内没有原账户，请重新指定账户。";
  }
  return { ...prior, account: index + 1 };
}

function instruments(view: Directory, scope: Scope) {
  const keys = new Set<string>();
  for (const [i, book] of view.lookup.accounts.entries()) {
    if (contributionMatches(book, i + 1, scope)) {
      for (const item of book.attribution.items) {
        if (
          item.symbol === scope.symbol &&
          itemMatches(item.type, scope.instrument)
        ) {
          keys.add(JSON.stringify([book.kind, item.market, item.type]));
        }
      }
    }
  }
  return keys;
}

async function priorDirectory(
  turn: PeriodTurn,
  range: Period,
  current: Directory
) {
  const prior = turn.prior?.period;
  if (!prior || sameRange(range, prior)) {
    return current;
  }
  const previous = await readPeriodHistory(turn, prior, prior);
  return typeof previous === "string"
    ? previous
    : periodDirectory(turn.data, previous, prior);
}

export interface PeriodContext {
  current: Directory;
  inherited: Scope | undefined;
  months: StoredThsMonth[];
  period: Snapshot;
  previous: Directory;
  question: string;
}

export async function readPeriodContext(
  turn: PeriodTurn,
  range: Period,
  text: string
): Promise<PeriodContext | { text: string }> {
  const { prior, data } = turn;
  const expected =
    prior?.period && sameRange(range, prior.period) ? prior.period : undefined;
  const months = await readPeriodHistory(turn, range, expected);
  if (typeof months === "string") {
    return { text: months };
  }
  const current = periodDirectory(data, months, range);
  const previous = await priorDirectory(turn, range, current);
  if (typeof previous === "string") {
    return { text: previous };
  }
  const question = onlyFollow.test(text) ? "" : text;
  const inherited = periodContext(prior, previous, current, question);
  if (typeof inherited === "string") {
    return { text: inherited };
  }
  const period = {
    start: range.start,
    end: range.end,
    versions: months.map((m) => m.revision),
  };
  return { current, previous, question, inherited, period, months };
}

export function changedInstrument(
  context: PeriodContext,
  scope: Scope,
  prior?: Scope
) {
  const { current, previous, inherited } = context;
  return Boolean(
    scope.symbol &&
      inherited?.symbol === scope.symbol &&
      prior &&
      previous !== current &&
      new Set([...instruments(previous, prior), ...instruments(current, scope)])
        .size > 1
  );
}

async function renderPeriod(turn: PeriodTurn, range: Period, text: string) {
  const { prior, today } = turn;
  const context = await readPeriodContext(turn, range, text);
  if ("text" in context) {
    return context;
  }
  const { current, question, inherited, period, months } = context;
  const scope =
    nextPage.test(text) && inherited?.period
      ? { ...inherited, offset: (inherited.offset ?? 0) + 1 }
      : periodSelection(current.lookup, question, inherited, today);
  if (typeof scope === "string") {
    return { text: scope, review: prior };
  }
  if (changedInstrument(context, scope, prior)) {
    return {
      text: "同一证券代码在两个区间对应不同市场或品种，无法沿用。请重新指定证券。",
    };
  }
  scope.period = period;
  const groups = current.lookup.accounts.flatMap((account, i) => {
    if (!contributionMatches(account, i + 1, scope)) {
      return [];
    }
    const books = current.sources.get(account.externalId) ?? [];
    return [periodGroup(books, account, i + 1, scope, period)];
  });
  const single = range.start === range.end;
  const dates = single ? range.start : `${range.start} 至 ${range.end}`;
  if (!groups.length) {
    return {
      text: `${dates} 没有匹配的账户或证券，不按零计算。`,
      review: scope,
    };
  }
  const result = renderGroups(groups, scope, prior);
  const footer = single
    ? "同花顺投资账本 · 当日明细"
    : `同花顺投资账本 · 按 ${months.length} 份本机月报的逐日明细汇总，缺失日期不补零。`;
  return { ...result, text: `${dates} · ${result.text}\n\n${footer}` };
}

export async function reviewThsPeriod(
  turn: PeriodTurn,
  q: string
): Promise<ChatResponse | undefined> {
  const parsed = parseThsPeriod(q, turn.today, turn.dateLikeNames);
  if (resetMonth.test(q) || (monthlyView.test(q) && !parsed)) {
    return;
  }
  if (typeof parsed === "string") {
    return { text: parsed, review: turn.prior };
  }
  if (!parsed) {
    return turn.prior?.period
      ? renderPeriod(turn, turn.prior.period, q)
      : undefined;
  }
  // A named month already chosen in the picker keeps the original monthly
  // view and its own reconciliation. Date ranges always use daily evidence.
  if (
    nameMonth.test(q) &&
    !complexPeriod.test(q) &&
    parsed.start === `${turn.data.month}-01` &&
    parsed.end === turn.data.through &&
    (monthlyView.test(parsed.text) ||
      !(turn.prior?.period || onlyFollow.test(parsed.text)))
  ) {
    return;
  }
  return await renderPeriod(turn, parsed, parsed.text);
}
