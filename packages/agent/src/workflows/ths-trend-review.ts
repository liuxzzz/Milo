import type { ChatResponse } from "@milo/contracts";
import { nextPage, symbolIssue } from "./review-query.js";
import { parseComparisonDates } from "./ths-comparison-dates.js";
import { periodSeries } from "./ths-comparison-evidence.js";
import { wantsOne } from "./ths-comparison-selection.js";
import { parseThsPeriod } from "./ths-period.js";
import { periodDirectory, reviewThsPeriod } from "./ths-period-review.js";
import { reviewThsPositions } from "./ths-position-review.js";
import { seriesFocus } from "./ths-series-focus.js";
import { parseTrendDates } from "./ths-trend-dates.js";
import {
  type Evidence,
  type TrendScope,
  trendGroups,
  trendReport,
} from "./ths-trend-report.js";
import {
  chooseTrend,
  focusedTrend,
  trendRef,
  trendSelection,
} from "./ths-trend-selection.js";
import type { Turn } from "./ths-window-context.js";
import { monthlyRequest } from "./ths-window-query.js";
import { reviewWindowRows } from "./ths-window-review.js";

const ordinal =
  /第\s*(?<number>1[0-2]|[1-9]|十[一二]?|[一二两三四五六七八九])\s*期|首期|末期|最后一期/u;
const prevPage = /^(?:请|看|返回)?(?:上一页|上页)[呢吧。？！!?]*$/u;
const trade = /流水|交易记录|交易明细|买卖|成交|清仓/u;
const position = /持仓|仓位|加仓|减仓|市值|持股|成本/u;
const legalMetric =
  /^(?:请|帮我|看看|查看|展开|只看|具体|详细|情况|数据|明细|详情|多少|收益归因|贡献|表现|盈亏|收益|趋势|比较|各期|对比|这只|股票|[的呢吗吧它，。！？!?\s])*$/u;
const legalTrade =
  /^(?:请|帮我|看看|查看|只看|这只|股票|交易|记录|买卖|明细|买入|卖出|申购|赎回|流水|成交|清仓|[的呢吗吧它，。！？!?\s])*$/u;
const legalPosition =
  /^(?:请|帮我|看看|查看|只看|这只|股票|持仓|仓位|加仓|减仓|成本|持股|数量|市值|变化|有没有|多少|[了的呢吗吧它，。！？!?\s])*$/u;
const selectPeriod =
  "请指定要核对的期数，例如「R1 第2期的交易流水」或「第1期的盈亏」。";
const staleRef = "R 编号仅限上次比较的本页。更换日期后请先查新列表。";
const digits = "零一二三四五六七八九十";
function periodNumber(match: RegExpExecArray, count: number) {
  const value = match.groups?.number?.replace("两", "二");
  if (!value) {
    return match[0] === "首期" ? 1 : count;
  }
  if (value === "十一") {
    return 11;
  }
  if (value === "十二") {
    return 12;
  }
  return Number(value) || digits.indexOf(value);
}

// Scope a follow-up to one actual period. Its historical accounts may have
// different ordinals from the combined directory used for the ranking.
function forPeriod(
  turn: Turn,
  evidence: Evidence,
  scope: TrendScope,
  n: number
) {
  const window = evidence.windows[n - 1];
  if (!window) {
    return selectPeriod;
  }
  const { months, period } = window;
  const directory = periodDirectory(turn.data, months, period);
  const original = scope.account && evidence.data.accounts[scope.account - 1];
  const books = directory.lookup.accounts;
  const account = original
    ? books.findIndex(
        (b) => b.externalId === original.externalId && b.kind === original.kind
      ) + 1
    : undefined;
  if (original && !(account && directory.sources.has(original.externalId))) {
    return "这一期缺少原账户，无法沿用该编号。";
  }
  const selected = books.filter(
    (b, i) =>
      (!account || account === i + 1) &&
      (!scope.asset || scope.asset === b.kind)
  );
  if (scope.symbol) {
    const issue = symbolIssue(selected, scope.symbol, scope.instrument);
    if (issue) {
      return issue;
    }
    const conflicting = selected.some((b) =>
      b.attribution.items.some(
        (row) =>
          row.symbol === scope.symbol &&
          scope.trend.market &&
          scope.trend.market !== row.market
      )
    );
    if (conflicting) {
      return "这一期同一代码有不同市场，无法沿用该编号。";
    }
  }
  return {
    kind: "ths" as const,
    view: "contribution" as const,
    revision: scope.revision,
    month: scope.month,
    period,
    account,
    asset: scope.asset,
    instrument: scope.instrument,
    symbol: scope.symbol,
  };
}

async function inspectPeriod(
  turn: Turn,
  evidence: Evidence,
  scope: TrendScope,
  n: number,
  rest: string
): Promise<ChatResponse> {
  const prior = forPeriod(turn, evidence, scope, n);
  if (typeof prior === "string") {
    return { text: prior, review: turn.prior };
  }
  const next = { ...turn, prior };
  const focus = prior.symbol ? "这只" : "";
  let result: ChatResponse | undefined;
  if (trade.test(rest) && legalTrade.test(rest)) {
    result = await reviewWindowRows(next, rest);
  } else if (position.test(rest) && legalPosition.test(rest)) {
    result = await reviewThsPositions(next, `${focus}${rest}呢`);
  } else if (legalMetric.test(rest)) {
    result = await reviewThsPeriod(next, `${focus}收益归因呢`);
  }
  return result ?? { text: selectPeriod, review: turn.prior };
}

function previous(turn: Turn): TrendScope | undefined {
  const { prior } = turn;
  if (prior?.trend && prior.view === "trend") {
    return { ...prior, trend: prior.trend };
  }
}

async function follow(
  turn: Turn,
  evidence: Evidence,
  last: TrendScope,
  text: string
): Promise<ChatResponse> {
  if (nextPage.test(text) || prevPage.test(text)) {
    const offset = (last.offset ?? 0) + (prevPage.test(text) ? -1 : 1);
    if (offset < 0) {
      return { text: "已是第一页。", review: last };
    }
    const page = { ...last, offset };
    return trendReport(evidence, page, trendGroups(evidence, page), last);
  }
  const tag = trendRef.test(text);
  const rest = text.replace(trendRef, "");
  const period = ordinal.exec(rest);
  const selected =
    tag || wantsOne(text) ? focusedTrend(evidence, last, text) : last;
  if (typeof selected === "string") {
    return { text: selected, review: last };
  }
  if (period) {
    if (!selected.symbol && selected.trend.filters.length) {
      return { text: chooseTrend, review: last };
    }
    const n = periodNumber(period, last.trend.periods.length);
    return await inspectPeriod(
      turn,
      evidence,
      selected,
      n,
      rest.replace(ordinal, "")
    );
  }
  if (trade.test(rest) || position.test(rest)) {
    return { text: selectPeriod, review: last };
  }
  if (tag) {
    if (!legalMetric.test(rest)) {
      return { text: chooseTrend, review: last };
    }
    return trendReport(evidence, selected, trendGroups(evidence, selected));
  }
  return render(evidence, text, selected, last);
}

function render(
  evidence: Evidence,
  text: string,
  prior?: TrendScope,
  previousScope?: TrendScope
) {
  const scope = trendSelection(evidence, text, prior);
  if (typeof scope === "string") {
    return { text: scope, review: previousScope };
  }
  return trendReport(evidence, scope, trendGroups(evidence, scope));
}

async function startTrend(
  turn: Turn,
  evidence: Evidence,
  text: string
): Promise<ChatResponse> {
  const bound = await seriesFocus(turn, evidence, text);
  if (typeof bound === "string") {
    return { text: bound };
  }
  const scope = trendSelection(evidence, bound.text, bound.focus);
  if (typeof scope === "string") {
    return { text: scope };
  }
  if (bound.market && scope.symbol === bound.focus?.symbol) {
    scope.trend.market = bound.market;
  }
  return trendReport(evidence, scope, trendGroups(evidence, scope));
}

export async function reviewThsTrend(
  turn: Turn,
  q: string
): Promise<ChatResponse | undefined> {
  const { prior, today } = turn;
  const parsed = parseTrendDates(q, today, turn.dateLikeNames);
  if (typeof parsed === "string") {
    return { text: parsed, review: prior };
  }
  const last = previous(turn);
  if (parsed) {
    if (trendRef.test(q) || ordinal.test(q)) {
      return { text: staleRef, review: prior };
    }
    const evidence = await periodSeries(turn, parsed.periods);
    if (typeof evidence === "string") {
      return { text: evidence };
    }
    return await startTrend(turn, evidence, parsed.text);
  }
  if (!last) {
    if (trendRef.test(q)) {
      return { text: chooseTrend, review: prior };
    }
    return;
  }
  if (
    monthlyRequest.test(q) ||
    parseComparisonDates(q, today, undefined, turn.dateLikeNames) ||
    parseThsPeriod(q, today, turn.dateLikeNames)
  ) {
    if (trendRef.test(q) || ordinal.test(q)) {
      return { text: staleRef, review: last };
    }
    return;
  }
  const { periods } = last.trend;
  const evidence = await periodSeries(turn, periods, periods);
  if (typeof evidence === "string") {
    return { text: evidence };
  }
  return await follow(turn, evidence, last, q);
}
