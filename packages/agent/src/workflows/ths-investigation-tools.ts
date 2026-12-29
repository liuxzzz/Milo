import type {
  InvestigationAccount,
  InvestigationScope,
  StoredThsMonth,
  ThsHistoryAccount,
} from "@milo/contracts";
import {
  analyzeThsCash,
  attributeThsPeriod,
  buildThsCurve,
  buildThsDrawdownDays,
  type ContributionLine,
  type HabitAnalysis,
  thsCurrencyCode,
  thsReportCurrencyIssue,
} from "@milo/domain";
import type { InvestigationStep } from "../agents/investigation-planner.js";
import type { Period } from "./review-period.js";
import {
  missingAccountRecords,
  type PeriodEvidence,
} from "./ths-period-evidence.js";
import { type WindowSource, windowRows } from "./ths-window-rows.js";

type Objective = InvestigationScope["objective"];
type RowSet = Exclude<ReturnType<typeof windowRows>, string>;
type Contribution = NonNullable<
  ReturnType<typeof attributeThsPeriod>["report"]
>;

export interface InvestigationContext extends PeriodEvidence {
  activity: HabitAnalysis | string;
  data: StoredThsMonth;
  objective: Objective;
  period: InvestigationScope["period"];
  riskPreference: string | undefined;
  windows: WindowSource[];
}

export interface AccountFindings {
  cash?: ReturnType<typeof analyzeThsCash>;
  currency: string | null;
  curve?: ReturnType<typeof buildThsCurve>;
  focus?: RowSet | string;
  gap?: string;
  kind: ThsHistoryAccount["kind"];
  leader?: ContributionLine;
  overlap?: number;
  page: InvestigationAccount;
  stress?: ReturnType<typeof buildThsDrawdownDays>;
  ties?: number;
  totals?: ReturnType<typeof attributeThsPeriod>;
  trades?: RowSet | string;
}

// Choose the next lookup from reconciled evidence. In a profitable period a
// loss question still looks at the detractors, and vice versa.
function principal(report: Contribution, objective: Objective) {
  const first = report.lines.at(0);
  const last = report.lines.at(-1);
  const gain = first?.profit.gt(0) ? first : undefined;
  const loss = last?.profit.lt(0) ? last : undefined;
  if (objective === "loss" || objective === "drawdown") {
    return loss;
  }
  if (objective === "gain") {
    return gain;
  }
  return report.total?.lt(0) ? loss : gain;
}

function identifyFocus(ctx: InvestigationContext, item: AccountFindings) {
  const report = item.totals?.report;
  if (!report?.reconciled) {
    return;
  }
  const leader = principal(report, ctx.objective);
  if (!leader) {
    return;
  }
  item.leader = leader;
  const tied = report.lines.filter((line) => line.profit.eq(leader.profit));
  item.ties = tied.length;
}
function investigateFocus(ctx: InvestigationContext, item: AccountFindings) {
  const { page, leader } = item;
  const report = item.totals?.report;
  if (!(leader && report) || item.ties !== 1) {
    return;
  }
  page.steps.push("focus");
  if (report.lines.filter((row) => row.symbol === leader.symbol).length !== 1) {
    item.focus = "该代码对应多种品种，无法唯一定位流水。";
    return;
  }
  const focus = windowRows(ctx.directory.lookup, ctx.windows, {
    account: page.account,
    symbol: leader.symbol,
  });
  item.focus = focus;
  if (typeof focus === "string" || !focus.trades.length) {
    return;
  }
  page.evidence.push("focus");
  if (typeof ctx.activity === "string") {
    return;
  }
  // Join by the original source coordinates, not by a date, name, or the
  // displayed ordinal (account order can change between statements).
  const ref = (month: string, account: number, entry: number) =>
    `${month}:${account}:${entry}`;
  const flagged = new Set(
    ctx.activity.deviations.flatMap((group) =>
      group.trades.map((t) => ref(t.month, t.sourceAccount, t.entry))
    )
  );
  item.overlap = focus.trades.filter((t) =>
    flagged.has(ref(t.month.month, t.sourceAccount, t.entry))
  ).length;
}

function investigateCurve(
  books: ThsHistoryAccount[],
  { period, riskPreference }: InvestigationContext,
  item: AccountFindings
) {
  const { page } = item;
  const { start, end } = period;
  page.steps.push("curve");
  item.curve = buildThsCurve(books, start, end, riskPreference);
  if (item.curve.maxDrawdownPct === null) {
    return;
  }
  page.evidence.push("curve");
}
function investigateStress(
  books: ThsHistoryAccount[],
  { start, end }: Period,
  item: AccountFindings
) {
  const { page } = item;
  page.steps.push("stress");
  item.stress = buildThsDrawdownDays(books, start, end);
  if (typeof item.stress !== "string" && item.stress.items.length) {
    page.evidence.push("stress");
  }
}

function accountGap(
  ctx: InvestigationContext,
  books: ThsHistoryAccount[],
  number: number,
  book: ThsHistoryAccount
) {
  if (books.length !== ctx.months.length) {
    return missingAccountRecords(ctx.months, book.externalId);
  }
  const anchor = ctx.data.accounts[number - 1];
  if (
    (anchor && anchor.kind !== book.kind) ||
    books.some((b) => b.kind !== book.kind)
  ) {
    return "账户类型有变化，无法按同一账户核对。";
  }
  const issue = thsReportCurrencyIssue(books);
  if (issue) {
    return `${issue}，未合并金额或比较净值。`;
  }
}

export interface AccountEntry {
  account: ThsHistoryAccount;
  books: ThsHistoryAccount[];
  number: number;
}
export function prepareAccount(
  ctx: InvestigationContext,
  entry: AccountEntry
): AccountFindings {
  const { account, books, number } = entry;
  const page: InvestigationAccount = {
    account: number,
    steps: ["trades"],
    evidence: [],
  };
  const item: AccountFindings = {
    page,
    kind: account.kind,
    currency: thsCurrencyCode(account.currency),
  };
  const gap = accountGap(ctx, books, number, account);
  const rows = windowRows(ctx.directory.lookup, ctx.windows, {
    account: number,
  });
  item.trades = rows;
  if (typeof rows !== "string" && rows.trades.length) {
    page.evidence.push("trades");
  }
  if (gap) {
    item.gap = gap;
  }
  return item;
}

export function checkAccount(
  ctx: InvestigationContext,
  books: ThsHistoryAccount[],
  item: AccountFindings,
  step: InvestigationStep
) {
  const { page } = item;
  const { start, end } = ctx.period;
  const through = ctx.months.at(-1)?.through ?? end;
  if (item.gap || page.steps.includes(step)) {
    return;
  }
  switch (step) {
    case "cash":
      page.steps.push("cash");
      item.cash = analyzeThsCash(books, start, end, through);
      if (item.cash.kind !== "unavailable") {
        page.evidence.push("cash");
      }
      break;
    case "attribution":
      page.steps.push("attribution");
      item.totals = attributeThsPeriod(books, start, end, through);
      if (item.totals.report || item.totals.profitIssues?.length) {
        page.evidence.push("attribution");
      }
      identifyFocus(ctx, item);
      break;
    case "focus":
      investigateFocus(ctx, item);
      break;
    case "curve":
      investigateCurve(books, ctx, item);
      break;
    case "stress":
      if (item.curve?.drawdown) {
        investigateStress(books, ctx.period, item);
      }
      break;
    default:
      break;
  }
}
