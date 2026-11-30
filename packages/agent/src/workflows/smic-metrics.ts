import type { SmicReport } from "@milo/connectors/smic";
import type { ComparisonBasis } from "@milo/domain";
import { z } from "zod";
import {
  hasSmicPeriod,
  outsideSmicQuarter,
  smicComparisons,
} from "./smic-comparison.js";

export const smicMetricSchema = z.enum([
  "grossMargin",
  "revenue",
  "utilization",
]);
export const smicCatalog = {
  schema: smicMetricSchema,
  description:
    '读取已选公告中的指标。参数只有 metrics，是指标名数组。毛利率（gross margin）用 grossMargin，产能利用率（capacity utilization）用 utilization，营收或销售收入（sales, revenue）用 revenue。例：{"metrics":["utilization"]}。未知问题用 {"metrics":[]}。',
};
export type SmicMetric = z.infer<typeof smicMetricSchema>;
const names = {
  grossMargin: "毛利率",
  revenue: "营收",
  utilization: "产能利用率",
} as const;
const interests = {
  grossMargin: /毛利率|gross\s+margin/iu,
  revenue: /营收|营业收入|销售收入|revenue|\bsales\b/iu,
  utilization: /产能利用率|利用率|稼动率|稼動率|utili[sz]ation/iu,
};
const margin =
  /Gross margin was\s+(?<current>\d+(?:\.\d+)?)%\s+in\s+(?<period>\dQ\d{2}),\s+compared to\s+(?<prior>\d+(?:\.\d+)?)%\s+in\s+(?<previous>\dQ\d{2})(?:,?\s+and\s+(?<yearValue>\d+(?:\.\d+)?)%\s+in\s+(?<yearPeriod>\dQ\d{2}))?/iu;
const revenue =
  /Revenue was\s+\$\s*(?<current>\d[\d,]*(?:\.\d+)?)\s+million\s+in\s+(?<period>\dQ\d{2}),\s+compared to\s+\$\s*(?<prior>\d[\d,]*(?:\.\d+)?)\s+million\s+in\s+(?<previous>\dQ\d{2})(?:,?\s+and\s+\$\s*(?<yearValue>\d[\d,]*(?:\.\d+)?)\s+million\s+in\s+(?<yearPeriod>\dQ\d{2}))?/iu;
const usd = /(?:currency figures|amounts).{0,100}US\s+Dollars/iu;
const utilization =
  /Shipment and Utilization\s+(?<period>\dQ\d{2})\s+(?<previous>\dQ\d{2})\s+QoQ\s+(?<yearPeriod>\dQ\d{2})\s+YoY\s+Wafer shipments.{0,220}?Utilization rate\s*(?:\(\s*\d+\s*\))?\s+(?<current>\d+(?:\.\d+)?)%\s+(?<prior>\d+(?:\.\d+)?)%(?:\s+(?<yearValue>\d+(?:\.\d+)?)%)?(?=\s*(?:Notes?:|$))/iu;
const metricClause = /[，,；;、。!?！？\n]|(?:以及|和|及)|\band\b/iu;
const fmt = Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
const token = (year: number, quarter: number) =>
  `${quarter}Q${String(year).slice(-2)}`;

export function smicPeriods({ year, quarter }: SmicReport) {
  return {
    current: token(year, quarter),
    previous: quarter > 1 ? token(year, quarter - 1) : token(year - 1, 4),
    yearAgo: token(year - 1, quarter),
  };
}

export function matchSmicMetrics(text: string) {
  return smicMetricSchema.options.filter((metric) =>
    interests[metric].test(text)
  );
}

// Narrow a compound request only when its comparison clauses each name their metric.
export function smicMetricQuestion(
  question: string,
  metric: SmicMetric
): string {
  const clauses = question.split(metricClause);
  if (
    outsideSmicQuarter(question) ||
    clauses.length < 2 ||
    clauses.some(
      (clause) => hasSmicPeriod(clause) && !matchSmicMetrics(clause).length
    )
  ) {
    return question;
  }
  const matched = clauses.filter((clause) => interests[metric].test(clause));
  return matched.some(hasSmicPeriod) ? matched.join(" ") : question;
}

const comparisonLabels = {
  quarter: { basis: "环比", prior: "上季" },
  year: { basis: "同比", prior: "去年同期" },
} as const;

function compareValues(
  metric: SmicMetric,
  current: string,
  prior: string,
  comparison: ComparisonBasis
) {
  const a = Number(current.replaceAll(",", ""));
  const b = Number(prior.replaceAll(",", ""));
  const delta = a - b;
  const { basis } = comparisonLabels[comparison];
  if (!delta) {
    return `${basis}持平`;
  }
  const direction = delta > 0 ? "增加" : "减少";
  if (metric === "revenue") {
    const rate = b > 0 ? `（${fmt.format(Math.abs(delta / b) * 100)}%）` : "";
    return `${basis}${direction} ${fmt.format(Math.abs(delta))} 百万美元${rate}`;
  }
  return `${basis}${direction} ${fmt.format(Math.abs(delta))} 个百分点`;
}

type PeriodFields = Partial<Record<string, string>>;

function comparisonValue(fields: PeriodFields, target: string) {
  const first = fields.previous === target ? fields.prior : undefined;
  const second = fields.yearPeriod === target ? fields.yearValue : undefined;
  return first && second && first !== second ? undefined : (first ?? second);
}

interface MetricRow {
  current: string;
  fields: PeriodFields;
  page: number;
  section: string;
}

const resultsTable =
  /Summary of (?<ordinal>First|Second|Third|Fourth) Quarter (?<year>\d{4}) Operating Results Amounts in US\$ thousands, except for earnings per share (?<period>[1-4]Q\d{2}) (?<previous>[1-4]Q\d{2}) QoQ (?<yearPeriod>[1-4]Q\d{2}) YoY\s+/iu;
const tableEnd = /Note:|[▪•\uf0a7]/u;
const tableMargin =
  /\bGross margin (?<current>\d+(?:\.\d+)?)% (?<prior>\d+(?:\.\d+)?)% (?<yearValue>\d+(?:\.\d+)?)%(?=\s+Earnings per share|\s*$)/iu;
const tableRevenue =
  /^Revenue (?<current>\d[\d,]*) (?<prior>\d[\d,]*) -?\d+(?:\.\d+)?% (?<yearValue>\d[\d,]*) -?\d+(?:\.\d+)?%(?=\s+Cost of sales|\s*$)/iu;
const ordinals = ["First", "Second", "Third", "Fourth"];
const millions = Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });
const thousandsToMillions = (value: string) =>
  millions.format(Number(value.replaceAll(",", "")) / 1000);

function resultsTableRow(
  report: SmicReport,
  metric: SmicMetric,
  page: string,
  pageNumber: number
): MetricRow | undefined {
  const heading = resultsTable.exec(page);
  const header = heading?.groups;
  const periods = smicPeriods(report);
  if (
    !(heading && header) ||
    header.ordinal !== ordinals[report.quarter - 1] ||
    Number(header.year) !== report.year ||
    header.period !== periods.current ||
    header.previous !== periods.previous ||
    header.yearPeriod !== periods.yearAgo
  ) {
    return;
  }
  const body =
    page.slice(heading.index + heading[0].length).split(tableEnd, 1)[0] ?? "";
  const row = (metric === "revenue" ? tableRevenue : tableMargin).exec(
    body
  )?.groups;
  if (!(row?.current && row.prior && row.yearValue)) {
    return;
  }
  const fields =
    metric === "revenue"
      ? {
          ...header,
          current: thousandsToMillions(row.current),
          prior: thousandsToMillions(row.prior),
          yearValue: thousandsToMillions(row.yearValue),
        }
      : {
          ...header,
          current: row.current,
          prior: row.prior,
          yearValue: row.yearValue,
        };
  return {
    fields,
    current: fields.current,
    page: pageNumber,
    section: "季度经营业绩表",
  };
}

function metricRows(report: SmicReport, metric: SmicMetric) {
  const pattern = { grossMargin: margin, revenue, utilization }[metric];
  const periods = smicPeriods(report);
  const rows: MetricRow[] = [];
  for (const [index, text] of report.pages.entries()) {
    if (metric !== "utilization" && index > 0) {
      const table = resultsTableRow(report, metric, text, index + 1);
      if (table) {
        rows.push(table);
      }
      continue;
    }
    if (metric === "revenue" && !usd.test(text)) {
      continue;
    }
    const fields = pattern.exec(text)?.groups;
    if (!fields?.current || fields.period !== periods.current) {
      continue;
    }
    if (metric === "utilization" && fields.previous !== periods.previous) {
      continue;
    }
    rows.push({
      fields,
      current: fields.current,
      page: index + 1,
      section:
        metric === "utilization" ? "Shipment and Utilization" : "季度业绩摘要",
    });
  }
  return rows;
}

export function smicStatement(
  report: SmicReport,
  metric: SmicMetric,
  question = ""
): string {
  const comparisons = smicComparisons(
    report,
    smicMetricQuestion(question, metric)
  );
  const { current, previous, yearAgo } = smicPeriods(report);
  if (!comparisons.length) {
    return `${names[metric]}：本份公告是 ${current} 的季度业绩，当前依据不足以核对所问期间或比较基准。`;
  }
  const rows = metricRows(report, metric);
  const unit = metric === "revenue" ? " 百万美元" : "%";
  return comparisons
    .map((comparison) => {
      const { prior: label, basis } = comparisonLabels[comparison];
      const target = comparison === "year" ? yearAgo : previous;
      for (const row of rows) {
        const value = comparisonValue(row.fields, target);
        if (value) {
          const change = compareValues(metric, row.current, value, comparison);
          return `${names[metric]}（${current}）为 ${row.current}${unit}，${label}（${target}）为 ${value}${unit}，${change}。来源：公告第 ${row.page} 页，${row.section}。`;
        }
      }
      return `${names[metric]}：本次公告未提取到本期（${current}）与${label}（${target}）可核对的${basis}数值，请核对原文。`;
    })
    .join("\n");
}
