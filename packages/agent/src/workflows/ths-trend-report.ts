import type {
  ChatResponse,
  ReviewCharts,
  ReviewScope,
  StoredThsMonth,
} from "@milo/contracts";
import { compareThsTrend } from "@milo/domain";
import { itemMatches } from "./review-query.js";
import type { periodSeries } from "./ths-comparison-evidence.js";
import {
  comparisonPages,
  rangeLabel,
  securityTitle,
  signed,
} from "./ths-comparison-report.js";
import { contributionMatches } from "./ths-contribution.js";

type Scope = Extract<ReviewScope, { kind: "ths" }>;
export type Trend = NonNullable<Scope["trend"]>;
export type TrendScope = Scope & { trend: Trend };
export type Evidence = Exclude<
  Awaited<ReturnType<typeof periodSeries>>,
  string
>;
type Result = ReturnType<typeof compareThsTrend>;
type Line = Result["lines"][number];
type Filter = Trend["filters"][number];
interface Choice {
  account: number;
  index: number;
  line: Line;
}
interface Group {
  account: number;
  result: Result;
  rows: Choice[];
  unknown: number;
}
interface Block {
  group: Group;
  rows: Choice[];
}

const tags: Record<Filter, string> = {
  dragging: "持续拖累",
  positive: "持续盈利",
  improving: "逐期改善",
  declining: "逐期下降",
  shrinkingLoss: "亏损逐期减少",
  growingLoss: "亏损逐期扩大",
  shrinkingGain: "盈利逐期减少",
  growingGain: "盈利逐期增加",
};
const tests = ["dragging", "positive", "improving", "declining"] as const;

function matches(line: Line, filter: Filter) {
  switch (filter) {
    case "shrinkingLoss":
      return line.dragging && line.improving;
    case "growingLoss":
      return line.dragging && line.declining;
    case "shrinkingGain":
      return line.positive && line.declining;
    case "growingGain":
      return line.positive && line.improving;
    default:
      return line[filter];
  }
}

function accepts(line: Line, scope: TrendScope) {
  const { filters, matchAll } = scope.trend;
  if (!filters.length) {
    return true;
  }
  const passes = (filter: Filter) => matches(line, filter);
  return matchAll ? filters.every(passes) : filters.some(passes);
}

export function trendGroups({ data, windows }: Evidence, scope: TrendScope) {
  let index = 0;
  const groups: Group[] = [];
  for (const [i, book] of data.accounts.entries()) {
    if (!contributionMatches(book, i + 1, scope)) {
      continue;
    }
    const periods = windows.map(({ directory, period, through }) => ({
      through,
      start: period.start,
      end: period.end,
      books: directory.sources.get(book.externalId) ?? [],
    }));
    if (!scope.account && periods.every((period) => !period.books.length)) {
      continue;
    }
    const result = compareThsTrend(periods);
    const eligible = result.lines.filter(
      (line) =>
        itemMatches(line.type, scope.instrument) &&
        (!scope.trend.market || line.market === scope.trend.market) &&
        (!scope.symbol || line.symbol === scope.symbol)
    );
    const start = index;
    const rows = eligible
      .filter((line) => accepts(line, scope))
      .map((line, j) => ({ line, index: start + j + 1, account: i + 1 }));
    index += rows.length;
    groups.push({
      account: i + 1,
      result,
      rows,
      unknown: eligible.filter((line) => !line.delta).length,
    });
  }
  return groups;
}

const amounts = (values: Line["values"]) => values.map(signed).join(" → ");
function description(line: Line) {
  if (!line.delta) {
    return "金额不全，无法判断趋势";
  }
  const labels = tests.filter((key) => line[key]).map((key) => tags[key]);
  if (!labels.length) {
    labels.push("未见连续同向变化");
  }
  return `${labels.join("、")}，末期较首期 ${signed(line.delta)}`;
}

function chartFor(
  { group, rows }: Block,
  data: StoredThsMonth,
  trend: Trend
): ReviewCharts {
  const items = rows.flatMap((row) => {
    const series = row.line.values.flatMap((v) => (v ? [v.toString()] : []));
    const amount = series.at(-1);
    if (
      !amount ||
      series.length !== trend.periods.length ||
      series.some((v) => v.length > 120)
    ) {
      return [];
    }
    return [{ label: securityTitle(data, row, "R"), series, amount }];
  });
  if (!items.length) {
    return [];
  }
  return [
    {
      title: "多期盈亏贡献",
      currency: `账户 ${group.account} · ${group.result.currency ?? "币种未知"}`,
      trendPeriods: trend.periods.map(({ start, end }) => ({ start, end })),
      items,
      count: group.rows.filter(({ line }) => line.delta).length,
    },
  ];
}

function coverage({ report, note }: Result["periods"][number], i: number) {
  if (report?.reconciled) {
    return "";
  }
  const gap = report?.difference;
  const detail = gap && !gap.isZero() ? `未解释差额 ${signed(gap)}。` : "";
  const reason = note.replace("币种未知，仅按同一账户的账本原值汇总。", "");
  return `第${i + 1}期 · ${detail}${reason || "未完全核对。"}`;
}

function groupText({ group, rows }: Block, data: StoredThsMonth, trend: Trend) {
  const { account, result, unknown } = group;
  const { currency, periods, note } = result;
  const coverageNotes = periods.map(coverage).filter(Boolean);
  const days = periods.map((p) => p.days).join(" / ");
  const totals = periods.map((p) => p.report?.total ?? null);
  const missing =
    unknown && trend.filters.length
      ? `另有 ${unknown} 项金额不全，未计入筛选。`
      : "";
  const entries = rows.map(
    (row) =>
      `- \`${securityTitle(data, row, "R")}\` · ${amounts(row.line.values)}（${description(row.line)}）`
  );
  return [
    `**账户 ${account} · ${currency ?? "币种未知"}**`,
    result.lines.length && totals.some(Boolean)
      ? `账户盈亏 ${amounts(totals)}`
      : "",
    entries.join("\n") || "没有可确认的匹配品种。",
    `各期有记录的天数为 ${days}。${coverageNotes.length ? "" : "各期均已核对。"}`,
    coverageNotes.join("  \n"),
    missing + note,
  ]
    .filter(Boolean)
    .join("\n\n");
}
function heading({ periods, filters, matchAll }: Trend) {
  const dates = periods.map((p, i) => `第${i + 1}期 ${rangeLabel(p)}`);
  const title =
    filters.map((key) => tags[key]).join(matchAll ? "且" : "或") || "多期盈亏";
  return [`**${title}**`, ...dates].join("  \n");
}

export function trendReport(
  evidence: Evidence,
  scope: TrendScope,
  groups: Group[],
  prior?: TrendScope
): ChatResponse {
  const long = scope.trend.periods.length > 6;
  const pages = comparisonPages(groups, long ? 1 : 2, long ? 4 : 6);
  const index = scope.offset ?? 0;
  const page = pages[index];
  if (!page) {
    return index
      ? { text: "已是最后一页。", review: prior }
      : {
          text: `${heading(scope.trend)}\n\n所查各期没有匹配的账户或证券，不按零计算。`,
          review: scope,
        };
  }
  const choices = page.flatMap(({ rows }) => rows.map((row) => row.index));
  const trend = { ...scope.trend, choices };
  const charts = page.flatMap((block) => chartFor(block, evidence.data, trend));
  const paging =
    pages.length > 1
      ? `第 ${index + 1}/${pages.length} 页。${index + 1 < pages.length ? "回复「下一页」继续。" : ""}`
      : "";
  const [tag] = choices;
  const guide = tag
    ? `回复「R${tag}」查看单只证券，或问「R${tag} 第2期的交易流水」。`
    : "";
  const text = [
    heading(trend),
    ...page.map((block) => groupText(block, evidence.data, trend)),
    paging + guide,
    "同花顺投资账本 · 各期按实际日期比较盈亏金额。持续拖累指每期都亏损，逐期改善指每期都高于上一期，两者可以同时成立。缺失金额不补零。",
  ]
    .filter(Boolean)
    .join("\n\n");
  return {
    text,
    review: { ...scope, trend },
    ...(charts.length ? { charts } : {}),
  };
}
