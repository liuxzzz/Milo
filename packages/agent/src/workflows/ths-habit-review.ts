import {
  type ChatResponse,
  habitPageSize,
  type InvestmentProfileSnapshot,
  investmentRules,
  type StoredThsMonth,
  type TradePriceBook,
} from "@milo/contracts";
import {
  analyzeThsHabits,
  analyzeTradeTiming,
  type HabitGroup,
} from "@milo/domain";
import type { ReadThsRange } from "./ths-cycle-evidence.js";
import {
  type HabitQuery,
  type HabitScope,
  habitQuery,
} from "./ths-habit-query.js";
import { renderHabits } from "./ths-habit-report.js";
import { readPeriodHistory } from "./ths-period-review.js";

interface Turn {
  data: StoredThsMonth;
  prices: (() => Promise<TradePriceBook>) | undefined;
  prior: HabitScope | undefined;
  profile: (() => Promise<InvestmentProfileSnapshot>) | undefined;
  readRange: ReadThsRange | undefined;
  signal: AbortSignal;
  today: string;
}
const stale = "相关月报或投资原则已经更新，请重新查「操作习惯」再选编号。";
function staleReport(view: HabitScope["view"]) {
  return {
    text:
      view === "timing"
        ? "相关月报或投资原则已更新。可问「重新核对所选月全部账户追涨杀跌」，再选择区间和账户。"
        : stale,
  };
}
const missing = "请从当前页选择有效的 G 分组编号或 E 流水编号。";
function onPage(
  n: number | undefined,
  p: { count: number; offset: number }
): n is number {
  return (
    !!n && n > p.offset && n <= Math.min(p.offset + habitPageSize, p.count)
  );
}

function move(
  query: HabitQuery,
  scope: HabitScope,
  groups: readonly Pick<HabitGroup, "trades">[]
) {
  const { action, number, prior } = query;
  if (!prior || action === "report") {
    return;
  }
  scope.offset = prior.offset;
  if (action === "back") {
    return;
  }
  scope.evidence = prior.evidence
    ? { ...prior.evidence, selected: undefined }
    : undefined;
  if (action === "group") {
    if (!onPage(number, scope)) {
      return missing;
    }
    const group = groups[number - 1];
    if (!group) {
      return missing;
    }
    scope.evidence = { group: number, count: group.trades.length, offset: 0 };
    return;
  }
  const page = scope.evidence ?? scope;
  if (action === "entry") {
    if (!(scope.evidence && onPage(number, page))) {
      return missing;
    }
    scope.evidence.selected = number;
    return;
  }
  const target =
    page.offset + (action === "next" ? habitPageSize : -habitPageSize);
  if (target < 0) {
    return "已经是第一页。";
  }
  if (target >= page.count) {
    return "没有更多记录了。";
  }
  page.offset = target;
  if (scope.evidence) {
    scope.evidence.selected = undefined;
  }
}
function wrongPage(
  scope: HabitScope,
  groups: readonly Pick<HabitGroup, "trades">[]
) {
  const { evidence } = scope;
  return (
    scope.count !== groups.length ||
    !!(evidence && groups[evidence.group - 1]?.trades.length !== evidence.count)
  );
}

function previousPeriod({ prior, period }: HabitQuery) {
  return prior?.period.start === period.start && prior.period.end === period.end
    ? prior.period
    : undefined;
}
function changedPrices(
  { prior, action, view }: HabitQuery,
  revision: string | null
) {
  return (
    prior &&
    action !== "report" &&
    view === "timing" &&
    prior.priceRevision !== revision
  );
}
async function run(turn: Turn, query: HabitQuery): Promise<ChatResponse> {
  const { data, readRange, today, signal } = turn;
  const { prior, period, account, view } = query;
  if (
    prior &&
    (prior.month !== data.month || prior.revision !== data.revision)
  ) {
    return staleReport(view);
  }
  if (period.end > today) {
    return { text: "请指定截至今天的日期范围。" };
  }
  const expected = previousPeriod(query);
  const months = await readPeriodHistory(
    { data, readRange, today, signal, prior: undefined },
    period,
    expected
  );
  if (typeof months === "string") {
    return { text: months };
  }
  const profile = await turn.profile?.();
  signal.throwIfAborted();
  const profileRevision = profile?.revision ?? null;
  if (prior && prior.profileRevision !== profileRevision) {
    return staleReport(view);
  }
  const rules = investmentRules(profile?.profile ?? null);
  const analysis = analyzeThsHabits(data, months, {
    ...period,
    account,
    rules,
  });
  if (typeof analysis === "string") {
    return { text: analysis };
  }
  const book = view === "timing" ? await turn.prices?.() : undefined;
  signal.throwIfAborted();
  const priceRevision = book?.revision ?? null;
  if (changedPrices(query, priceRevision)) {
    return { text: "行情已变更。请重新查询对应区间的「追涨杀跌」，再选编号。" };
  }
  const timing =
    view === "timing"
      ? analyzeTradeTiming(analysis, months, book?.rows ?? [])
      : [];
  const groups = view === "timing" ? timing : analysis[view];
  if (prior && query.action !== "report" && wrongPage(prior, groups)) {
    return staleReport(view);
  }
  const scope: HabitScope = {
    kind: "habits",
    month: data.month,
    revision: data.revision,
    profileRevision,
    ...(view === "timing" ? { priceRevision } : {}),
    period: {
      start: period.start,
      end: period.end,
      versions: months.map((m) => m.revision),
    },
    account,
    view,
    offset: 0,
    count: groups.length,
  };
  const notice = move(query, scope, groups);
  return renderHabits(scope, analysis, rules, data, months, notice, timing);
}

export function reviewHabits(turn: Turn, question: string) {
  const query = habitQuery(question, turn.data, turn.today, turn.prior);
  if (!query) {
    return;
  }
  if (typeof query === "string") {
    return { text: query };
  }
  return run(turn, query);
}
