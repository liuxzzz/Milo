import {
  type ChatResponse,
  type InvestigationScope,
  type InvestmentProfileSnapshot,
  investigationActions,
  investigationPageSize,
  investmentRules,
  type StoredThsMonth,
} from "@milo/contracts";
import { analyzeThsHabits } from "@milo/domain";
import type { InvestigationPlanner } from "../agents/investigation-planner.js";
import { renderCashReport } from "./ths-cash-report.js";
import { reviewThsCurve } from "./ths-curve-review.js";
import type { ReadThsRange } from "./ths-cycle-evidence.js";
import { renderHabits } from "./ths-habit-report.js";
import { investigatePage } from "./ths-investigation-plan.js";
import {
  type InvestigationQuery,
  investigationQuery,
} from "./ths-investigation-query.js";
import { investigationReport } from "./ths-investigation-report.js";
import type {
  AccountFindings,
  InvestigationContext,
} from "./ths-investigation-tools.js";
import {
  accountsInRange,
  periodDirectory,
  readPeriodHistory,
  sameRange,
} from "./ths-period-evidence.js";
import { reviewThsPeriod } from "./ths-period-review.js";
import type { Scope } from "./ths-window-query.js";
import { listRows } from "./ths-window-text.js";

interface Turn {
  data: StoredThsMonth;
  investigate: InvestigationPlanner | undefined;
  profile: (() => Promise<InvestmentProfileSnapshot>) | undefined;
  readRange: ReadThsRange | undefined;
  signal: AbortSignal;
  today: string;
}
const stale = "月报、账户范围或个人原则已更新，请重新查「综合复盘」。";

function baseScope({
  month,
  revision,
  period,
  account,
}: InvestigationScope): Scope {
  return {
    kind: "ths",
    view: "contribution",
    month,
    revision,
    period,
    account,
  };
}
function reviewActivity(
  ctx: InvestigationContext,
  scope: InvestigationScope,
  rules: string[],
  view: "days" | "deviations"
) {
  const { activity, data, months } = ctx;
  if (typeof activity === "string") {
    return { text: activity };
  }
  const { period, account, month, revision, profileRevision } = scope;
  return renderHabits(
    {
      kind: "habits",
      month,
      revision,
      period,
      profileRevision,
      account,
      view,
      offset: 0,
      count: activity[view].length,
    },
    activity,
    rules,
    data,
    months
  );
}

function openTrades(
  ctx: InvestigationContext,
  base: Scope,
  item: AccountFindings,
  focus: boolean
) {
  const rows = focus ? item.focus : item.trades;
  if (!rows || typeof rows === "string" || !rows.trades.length) {
    return { text: stale };
  }
  return listRows(
    {
      directory: ctx.directory.lookup,
      windows: ctx.windows,
      items: rows.trades,
      warnings: rows.warnings,
    },
    {
      ...base,
      symbol: focus ? item.leader?.symbol : undefined,
      windowRows: { kind: "trades", offset: 0, choices: [] },
    }
  );
}

type Action = NonNullable<InvestigationQuery["action"]>;
async function detail(
  ctx: InvestigationContext,
  turn: Turn,
  scope: InvestigationScope,
  action: Action,
  items: AccountFindings[],
  rules: string[]
): Promise<ChatResponse> {
  const { account, source } = action;
  // Recheck evaluated choices, never take a symbol, transaction, rule, or
  // monetary amount from the conversation as an instruction to a tool.
  if (
    !investigationActions(scope).some((a) => a.question === action.question)
  ) {
    return { text: stale };
  }
  if (source === "behavior" || source === "rules") {
    return reviewActivity(
      ctx,
      scope,
      rules,
      source === "rules" ? "deviations" : "days"
    );
  }
  const item = items.find((i) => i.page.account === account);
  if (!(item && account)) {
    return { text: stale };
  }
  const base = { ...baseScope(scope), account };
  const { months, period, directory: current } = ctx;
  if (source === "trades" || source === "focus") {
    return openTrades(ctx, base, item, source === "focus");
  }
  if (source === "cash") {
    return renderCashReport(
      {
        current,
        previous: current,
        months,
        period,
        inherited: undefined,
        question: "",
      },
      { ...base, view: "cash", offset: 0 }
    );
  }
  const cached = {
    ...turn,
    prior: undefined,
    positionSnapshots: undefined,
    readRange: (first: string, last: string) =>
      Promise.resolve(
        months.filter((m) => m.month >= first && m.month <= last)
      ),
  };
  const dates =
    period.start === period.end
      ? period.start
      : `${period.start}到${period.end}`;
  const q = `${dates}账户${account}的`;
  if (source === "attribution") {
    return (await reviewThsPeriod(cached, `${q}收益归因`)) ?? { text: stale };
  }
  const chart = await reviewThsCurve(cached, `${q}收益曲线`);
  if (
    source === "stress" &&
    chart?.review?.kind === "ths" &&
    chart.review.curve
  ) {
    return (
      (await reviewThsCurve(
        { ...cached, prior: chart.review },
        `账户${account}回撤期间逐日归因`
      )) ?? { text: stale }
    );
  }
  return chart ?? { text: stale };
}

function activityChoices(
  ctx: InvestigationContext
): InvestigationScope["activity"] {
  if (typeof ctx.activity === "string") {
    return [];
  }
  return ctx.activity.checked.length ? ["behavior", "rules"] : ["behavior"];
}

function planning(turn: Turn, query: InvestigationQuery) {
  const { prior, account, objective, period, offset } = query;
  if (
    prior &&
    account === prior.account &&
    objective === prior.objective &&
    offset === prior.offset &&
    sameRange(prior.period, period)
  ) {
    return { choose: undefined, replay: prior.guided };
  }
  return { choose: turn.investigate, replay: undefined };
}

async function run(
  turn: Turn,
  query: InvestigationQuery
): Promise<ChatResponse> {
  const { prior, objective, account, offset, action } = query;
  const { data, today, signal } = turn;
  const { start, end } = query.period;
  if (
    prior &&
    (prior.month !== data.month || prior.revision !== data.revision)
  ) {
    return { text: stale };
  }
  if (end > today) {
    return { text: "请指定截至今天的复盘区间。" };
  }
  const expected =
    prior && sameRange(prior.period, query.period) ? prior.period : undefined;
  const months = await readPeriodHistory(
    { ...turn, prior: undefined },
    { start, end },
    expected
  );
  if (typeof months === "string") {
    return { text: months };
  }
  const profile = await turn.profile?.();
  signal.throwIfAborted();
  const profileRevision = profile?.revision ?? null;
  if (prior && prior.profileRevision !== profileRevision) {
    return { text: stale };
  }
  const period = { start, end, versions: months.map((m) => m.revision) };
  const rules = investmentRules(profile?.profile ?? null);
  const ctx: InvestigationContext = {
    months,
    data,
    period,
    objective,
    directory: periodDirectory(data, months, period),
    riskPreference: profile?.profile?.riskPreference,
    windows: [{ start, end, months, side: "period" }],
    activity: analyzeThsHabits(data, months, { account, start, end, rules }),
  };
  const entries = accountsInRange(ctx.directory, {
    kind: "ths",
    view: "contribution",
    month: data.month,
    revision: data.revision,
    account,
    period,
  });
  if (!entries.length) {
    return { text: "区间内没有可复盘的账户，未按零计算。" };
  }
  if (
    offset >= entries.length ||
    (expected &&
      prior &&
      prior.account === account &&
      prior.count !== entries.length)
  ) {
    return { text: stale };
  }
  const { items, guided } = await investigatePage(
    ctx,
    entries.slice(offset, offset + investigationPageSize),
    {
      signal,
      ...planning(turn, query),
    }
  );
  const scope: InvestigationScope = {
    kind: "investigation",
    month: data.month,
    revision: data.revision,
    period,
    objective,
    profileRevision,
    account,
    offset,
    count: entries.length,
    activity: activityChoices(ctx),
    guided,
    page: items.map((item) => item.page),
  };
  if (action) {
    return detail(ctx, turn, scope, action, items, rules);
  }
  return {
    review: scope,
    text: investigationReport(ctx, scope, items, rules.length),
  };
}

export function reviewInvestigation(
  turn: Turn,
  question: string,
  prior?: InvestigationScope
): ChatResponse | Promise<ChatResponse> | undefined {
  const query = investigationQuery(question, turn.data, turn.today, prior);
  if (typeof query === "string") {
    return { text: query, review: prior };
  }
  if (query) {
    return run(turn, query);
  }
}
