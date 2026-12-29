import type {
  ChatResponse,
  ReviewScope,
  StoredThsMonth,
  ThsHistoryAccount,
} from "@milo/contracts";
import { attributeThsPeriod } from "@milo/domain";
import type { Period } from "./review-period.js";
import { itemMatches, nextPage, readAccount } from "./review-query.js";
import {
  type ContributionGroup,
  contributionMatches,
  rankGroup,
  renderGroups,
} from "./ths-contribution.js";
import { parseThsPeriod } from "./ths-period.js";
import {
  accountsInRange,
  missingAccountRecords,
  type PeriodEvidence,
  type PeriodTurn,
  periodDirectory,
  priorDirectory,
  readPeriodHistory,
  sameRange,
} from "./ths-period-evidence.js";
import { inheritsPeriod, periodSelection } from "./ths-review.js";

type Scope = Extract<ReviewScope, { kind: "ths" }>;
type Snapshot = NonNullable<Scope["period"]>;

export {
  type PeriodTurn,
  periodDirectory,
  readPeriodHistory,
} from "./ths-period-evidence.js";

const monthlyView =
  /清仓|流水|平仓|交易|成交|手续费|买入|卖出|卖掉|买卖|申购|赎回|转入|转出|资产变动|资金|现金|分红|日历|每日|每天|逐日|按日|净值|单笔|这笔|那笔|备注|#|费用/u;
const resetMonth = /所选月|选中月|当月|该月|月报|月度/u;
const complexPeriod =
  /上上|上一|以来|到|至|[~～—–]|\d{4}[-/]\d{1,2}[-/]\d{1,2}/u;
const nameMonth = /上个?月|这个?月|本月|\d{1,2}月(?!\d)|\d{4}-\d{2}(?!-|\d)/u;
const onlyFollow =
  /^(?:那|再看|换成|看看|改成|呢|如何|怎么样|[？?，。！!\s])*$/u;
const currency = /^[A-Z]{3}$/iu;

function periodGroup(
  books: ThsHistoryAccount[],
  account: ThsHistoryAccount,
  index: number,
  scope: Scope,
  { period: range, months }: PeriodContext
): ContributionGroup {
  const unit =
    account.currency && currency.test(account.currency)
      ? account.currency.toUpperCase()
      : "币种未知";
  const kind = account.kind === "stock" ? "股票" : "基金";
  const header = `账户 ${index}（${kind} · ${unit}）`;
  const label = `账户 ${index} · ${unit}`;
  if (books.length < months.length) {
    return {
      currency: label,
      header: `账户 ${index}（${kind}）`,
      lines: [],
      note: missingAccountRecords(months, account.externalId),
    };
  }
  const result = attributeThsPeriod(
    books,
    range.start,
    range.end,
    months.at(-1)?.through
  );
  const cutoff =
    result.lastDay && range.start !== range.end
      ? ` · 共 ${result.days} 天有记录，最近一天为 ${result.lastDay}`
      : "";
  const group: ContributionGroup = {
    currency: label,
    header: header + cutoff,
    note:
      result.note +
      (result.profitIssues
        ?.slice(0, 3)
        .map(({ month, detail }) => `${month} ${detail}`)
        .join("") ?? ""),
    lines: [],
  };
  return result.report ? rankGroup(group, result.report, scope) : group;
}

type Directory = ReturnType<typeof periodDirectory>;
interface AccountIssue {
  numberChanged?: boolean;
  text: string;
}

// An ordinal in a date-switching follow-up refers to the last visible
// directory. Do not silently assign a historical account number to a new ID.
function periodContext(
  prior: Scope | undefined,
  previous: Directory,
  current: Directory,
  explicit: number | undefined
): Scope | AccountIssue | undefined {
  if (explicit && previous !== current) {
    const before = previous.lookup.accounts[explicit - 1];
    const after = current.lookup.accounts[explicit - 1];
    if (
      before?.externalId !== after?.externalId ||
      before?.kind !== after?.kind
    ) {
      return {
        numberChanged: true,
        text: "切换区间后账户序号发生变化。请先查询新区间的全部账户，再按序号选择。",
      };
    }
  }
  if (!prior?.account || explicit || previous === current) {
    return prior;
  }
  const anchor = previous.lookup.accounts[prior.account - 1];
  const index = current.lookup.accounts.findIndex(
    (a) => a.externalId === anchor?.externalId && a.kind === anchor.kind
  );
  if (!anchor || index < 0 || !current.sources.has(anchor.externalId)) {
    return { text: "新区间内没有原账户，请重新指定账户。" };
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

// Reports share account identity and revision checks, but each view decides
// when a question implicitly refers to the previous selection.
export async function periodAccounts(
  turn: PeriodTurn,
  range: Period,
  months: StoredThsMonth[],
  question: string,
  keep: boolean
): Promise<PeriodAccounts | AccountIssue> {
  const directory = periodDirectory(turn.data, months, range);
  return await selectPeriodAccounts(
    turn,
    { directory, months },
    question,
    keep,
    range
  );
}

export async function selectPeriodAccounts(
  turn: PeriodTurn,
  evidence: PeriodEvidence,
  question: string,
  keep: boolean,
  range?: Period,
  resolved?: PeriodEvidence
): Promise<PeriodAccounts | AccountIssue> {
  const { directory: current } = evidence;
  const selection = readAccount(question, current.lookup, "该区间");
  if (typeof selection === "string") {
    return { text: selection };
  }
  const inherit = keep ? turn.prior : undefined;
  const previous =
    inherit || selection.explicit
      ? await priorDirectory(turn, evidence, range, resolved)
      : current;
  if (typeof previous === "string") {
    return { text: previous };
  }
  const inherited = periodContext(
    inherit,
    previous,
    current,
    selection.explicit
  );
  if (inherited && "text" in inherited) {
    return inherited;
  }
  return { current, previous, inherited, selection };
}

export interface PeriodAccounts
  extends Pick<PeriodContext, "current" | "previous" | "inherited"> {
  selection: Exclude<ReturnType<typeof readAccount>, string>;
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
  const { prior } = turn;
  const expected =
    prior?.period && sameRange(range, prior.period) ? prior.period : undefined;
  const months = await readPeriodHistory(turn, range, expected);
  if (typeof months === "string") {
    return { text: months };
  }
  const question = onlyFollow.test(text) ? "" : text;
  const accounts = await periodAccounts(
    turn,
    range,
    months,
    question,
    inheritsPeriod(question, prior)
  );
  if ("text" in accounts) {
    return { text: accounts.text };
  }
  const { current, previous, inherited } = accounts;
  const period = {
    start: range.start,
    end: range.end,
    versions: months.map((m) => m.revision),
  };
  return { current, previous, question, inherited, period, months };
}

export function changedInstrument(
  context: Pick<PeriodContext, "current" | "previous" | "inherited">,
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
  const groups = accountsInRange(current, scope).flatMap(
    ({ account, number, books }) =>
      contributionMatches(account, number, scope)
        ? [periodGroup(books, account, number, scope, context)]
        : []
  );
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
