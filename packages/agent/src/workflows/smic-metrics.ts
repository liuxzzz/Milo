import type { SmicReport } from "@milo/connectors/smic";
import { smicFilingEvidenceSchema } from "@milo/contracts";
import {
  type ComparisonBasis,
  readComparisonBasis,
  requestedSmicCashMetrics,
} from "@milo/domain";
import { z } from "zod";
import {
  hasSmicPeriod,
  outsideSmicQuarter,
  smicComparisons,
} from "./smic-comparison.js";
import {
  consolidatedProfit,
  operatingCashFlow,
  thousandsToMillions,
} from "./smic-financial-rows.js";

export const smicMetricSchema = z.enum([
  "grossMargin",
  "revenue",
  "utilization",
  "netProfit",
  "operatingCashFlow",
]);
export const smicCatalog = {
  schema: smicMetricSchema,
  description:
    '读取已选公告中的指标。参数只有 metrics，是指标名数组。毛利率用 grossMargin，产能利用率用 utilization，营收或销售收入用 revenue，合并本期净利润（net profit）用 netProfit，经营活动现金流量净额（operating cash flow）用 operatingCashFlow。例：{"metrics":["utilization"]}。未知问题用 {"metrics":[]}。',
};
export type SmicMetric = z.infer<typeof smicMetricSchema>;
const names = {
  grossMargin: "毛利率",
  revenue: "营收",
  utilization: "产能利用率",
  netProfit: "合并本期净利润",
  operatingCashFlow: "经营活动现金流量净额",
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
const money = Intl.NumberFormat("zh-CN", { maximumFractionDigits: 3 });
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
  const cashMetrics = requestedSmicCashMetrics(text);
  return smicMetricSchema.options.filter((metric) =>
    metric === "netProfit" || metric === "operatingCashFlow"
      ? cashMetrics.includes(metric)
      : interests[metric].test(text)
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
  const matched = clauses.filter((clause) =>
    matchSmicMetrics(clause).includes(metric)
  );
  // A named reporting quarter alone does not decide how to compare it.
  // In “第二季度净利润和经营现金流同比”, the trailing basis belongs to both.
  return matched.some((clause) => readComparisonBasis(clause).bases.length > 0)
    ? matched.join(" ")
    : question;
}

const comparisonLabels = {
  quarter: { basis: "环比", prior: "上季" },
  year: { basis: "同比", prior: "去年同期" },
} as const;

function compareValues(
  metric: SmicMetric,
  delta: number,
  prior: number,
  comparison: ComparisonBasis
) {
  const { basis } = comparisonLabels[comparison];
  if (!delta) {
    return `${basis}持平`;
  }
  const direction = delta > 0 ? "增加" : "减少";
  if (metric !== "grossMargin" && metric !== "utilization") {
    const rate =
      prior > 0 ? `（${fmt.format(Math.abs(delta / prior) * 100)}%）` : "";
    return `${basis}${direction} ${money.format(Math.abs(delta))} 百万美元${rate}`;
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
  /^(?:-\s*\d+\s*-\s*)?Summary of (?<ordinal>First|Second|Third|Fourth) Quarter (?<year>\d{4}) Operating Results Amounts in US\$ thousands, except for earnings per share (?<period>[1-4]Q\d{2}) (?<previous>[1-4]Q\d{2}) QoQ (?<yearPeriod>[1-4]Q\d{2}) YoY\s+/iu;
const tableEnd = /Note:|[▪•\uf0a7]/u;
const tableMargin =
  /\bGross margin (?<current>\d+(?:\.\d+)?)% (?<prior>\d+(?:\.\d+)?)% (?<yearValue>\d+(?:\.\d+)?)%(?=\s+Earnings per share|\s*$)/iu;
const tableRevenue =
  /^Revenue (?<current>\d[\d,]*) (?<prior>\d[\d,]*) -?\d+(?:\.\d+)?% (?<yearValue>\d[\d,]*) -?\d+(?:\.\d+)?%(?=\s+Cost of sales|\s*$)/iu;
const ordinals = ["First", "Second", "Third", "Fourth"];

function resultsTableRow(
  report: SmicReport,
  metric: "netProfit" | "revenue" | "grossMargin",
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
  if (metric === "netProfit") {
    const profit = consolidatedProfit(body.trim());
    return (
      profit && {
        current: profit.current,
        fields: { ...header, ...profit },
        page: pageNumber,
        section: "季度经营业绩表",
      }
    );
  }
  const row = (metric === "revenue" ? tableRevenue : tableMargin).exec(
    body
  )?.groups;
  if (!(row?.current && row.prior && row.yearValue)) {
    return;
  }
  const current =
    metric === "revenue" ? thousandsToMillions(row.current) : row.current;
  const prior =
    metric === "revenue" ? thousandsToMillions(row.prior) : row.prior;
  const yearValue =
    metric === "revenue" ? thousandsToMillions(row.yearValue) : row.yearValue;
  if (!(current && prior && yearValue)) {
    return;
  }
  return {
    fields: { ...header, current, prior, yearValue },
    current,
    page: pageNumber,
    section: "季度经营业绩表",
  };
}

function summaryMetricRow(
  metric: "grossMargin" | "revenue" | "utilization",
  text: string,
  page: number,
  periods: ReturnType<typeof smicPeriods>
): MetricRow | undefined {
  const pattern = { grossMargin: margin, revenue, utilization }[metric];
  if (metric === "revenue" && !usd.test(text)) {
    return;
  }
  const fields = pattern.exec(text)?.groups;
  if (!fields?.current || fields.period !== periods.current) {
    return;
  }
  if (metric === "utilization" && fields.previous !== periods.previous) {
    return;
  }
  return {
    fields,
    current: fields.current,
    page,
    section:
      metric === "utilization" ? "Shipment and Utilization" : "季度业绩摘要",
  };
}

function cashFlowRows(report: SmicReport) {
  const periods = smicPeriods(report);
  const rows: MetricRow[] = [];
  for (const [index, text] of report.pages.entries()) {
    const fields = operatingCashFlow(
      text,
      periods.current,
      periods.previous,
      periods.yearAgo
    );
    // A malformed or conflicting cash-flow table cannot be reconciled with another edition.
    if (fields === null) {
      return [];
    }
    if (fields) {
      rows.push({
        current: fields.current,
        fields,
        page: index + 1,
        section: "现金流量表",
      });
    }
  }
  for (const column of ["current", "prior", "yearValue"]) {
    const values = rows.flatMap(({ fields }) =>
      fields[column] === undefined ? [] : [fields[column]]
    );
    if (new Set(values).size > 1) {
      return [];
    }
  }
  return rows;
}

function metricRows(report: SmicReport, metric: SmicMetric) {
  const periods = smicPeriods(report);
  const rows: MetricRow[] = [];
  if (metric === "operatingCashFlow") {
    return cashFlowRows(report);
  }
  if (metric === "netProfit") {
    return report.pages.flatMap((text, index) => {
      const table = resultsTableRow(report, metric, text, index + 1);
      return table ? [table] : [];
    });
  }
  for (const [index, text] of report.pages.entries()) {
    if (metric !== "utilization" && index > 0) {
      const table = resultsTableRow(report, metric, text, index + 1);
      if (table) {
        rows.push(table);
      }
      continue;
    }
    const row = summaryMetricRow(metric, text, index + 1, periods);
    if (row) {
      rows.push(row);
    }
  }
  return rows;
}

// A historical standalone figure may no longer be comparable after a restatement.
const revisedFigures =
  /\b(?:restated|restatement|revised|re-presented|as adjusted|(?<!may be )reclassified|reclassification)\b/iu;
function identifiesOriginalReport(report: SmicReport) {
  const schema = smicFilingEvidenceSchema.shape;
  return (
    Number.isInteger(report.quarter) &&
    report.quarter >= 1 &&
    report.quarter <= 4 &&
    schema.accession.safeParse(report.accession).success &&
    report.accession.startsWith(`smic-${report.year}q${report.quarter}-`) &&
    schema.url.safeParse(report.url).success &&
    schema.filedOn.safeParse(report.filedOn).success &&
    report.filedOn >=
      new Date(Date.UTC(report.year, report.quarter * 3, 0))
        .toISOString()
        .slice(0, 10) &&
    !report.pages.some((page) => revisedFigures.test(page))
  );
}

function archiveCashRow(report: SmicReport, archive: SmicReport) {
  if (
    archive.year !== report.year - 1 ||
    archive.quarter !== report.quarter ||
    archive.filedOn >= report.filedOn ||
    archive.url === report.url ||
    !identifiesOriginalReport(archive)
  ) {
    return;
  }
  return cashFlowRows(archive)[0];
}

function comparisonEvidence(row: MetricRow, value: string, citation = "") {
  const prior = Number(value.replaceAll(",", ""));
  const delta = Number(row.current.replaceAll(",", "")) - prior;
  return { row, value, prior, delta, citation };
}

function verifiedComparisons(
  report: SmicReport,
  metric: SmicMetric,
  question: string,
  archive?: SmicReport | null
) {
  const scopedQuestion = smicMetricQuestion(question, metric);
  const fullComparisons = smicComparisons(report, question);
  const comparisons =
    scopedQuestion === question || !fullComparisons.length
      ? fullComparisons
      : smicComparisons(report, scopedQuestion);
  const { previous, yearAgo } = smicPeriods(report);
  const rows = metricRows(report, metric);
  return comparisons.map((basis) => {
    const target = basis === "year" ? yearAgo : previous;
    const matches = rows.flatMap((row) => {
      const value = comparisonValue(row.fields, target);
      if (value === undefined) {
        return [];
      }
      return [comparisonEvidence(row, value)];
    });
    const [first] = matches;
    const conflict =
      first &&
      (metric === "netProfit" || metric === "operatingCashFlow") &&
      matches.some(
        (m) => m.value !== first.value || m.row.current !== first.row.current
      );
    const [current] = rows;
    const needsArchive =
      basis === "year" &&
      metric === "operatingCashFlow" &&
      !!current &&
      !matches.length &&
      identifiesOriginalReport(report);
    let evidence = conflict ? undefined : first;
    if (needsArchive && archive) {
      const archived = archiveCashRow(report, archive);
      if (archived) {
        const url = new URL(archive.url).href
          .replaceAll("(", "%28")
          .replaceAll(")", "%29");
        const citation = `\n去年同期原文：[${target} ${archived.section}，第 ${archived.page} 页](${url}#page=${archived.page} "${archive.accession}")`;
        evidence = comparisonEvidence(current, archived.current, citation);
      }
    }
    return { basis, target, evidence, needsArchive };
  });
}

export function needsSmicArchive(
  report: SmicReport,
  metric: SmicMetric,
  question: string
) {
  return (
    metric === "operatingCashFlow" &&
    verifiedComparisons(report, metric, question).some(
      (comparison) => comparison.needsArchive
    )
  );
}

export function smicMovements(
  report: SmicReport,
  metric: SmicMetric,
  question: string,
  archive?: SmicReport | null
): { basis: ComparisonBasis; direction: "up" | "down" | "flat" }[] {
  return verifiedComparisons(report, metric, question, archive).flatMap(
    ({ basis, evidence }) => {
      if (!evidence) {
        return [];
      }
      let direction: "up" | "down" | "flat" = "flat";
      if (evidence.delta > 0) {
        direction = "up";
      } else if (evidence.delta < 0) {
        direction = "down";
      }
      return [{ basis, direction }];
    }
  );
}

export function smicStatement(
  report: SmicReport,
  metric: SmicMetric,
  question = "",
  archive?: SmicReport | null
): string {
  const comparisons = verifiedComparisons(report, metric, question, archive);
  const { current } = smicPeriods(report);
  if (!comparisons.length) {
    return `${names[metric]}：本份公告是 ${current} 的季度业绩，当前依据不足以核对所问期间或比较基准。`;
  }
  const unit =
    metric === "grossMargin" || metric === "utilization" ? "%" : " 百万美元";
  return comparisons
    .map(({ basis: comparison, target, evidence, needsArchive }) => {
      const { prior: label, basis } = comparisonLabels[comparison];
      if (evidence) {
        const { row, value, delta, prior } = evidence;
        const change = compareValues(metric, delta, prior, comparison);
        return `${names[metric]}（${current}）为 ${row.current}${unit}，${label}（${target}）为 ${value}${unit}，${change}。来源：公告第 ${row.page} 页，${row.section}。${evidence.citation}`;
      }
      if (needsArchive && archive !== undefined) {
        return archive === null
          ? `${names[metric]}：本期（${current}）公告缺少去年同期数，官方年度目录中未找到${target}公告，无法计算同比。`
          : `${names[metric]}：本期（${current}）公告缺少去年同期数；未能从归档公告核实同口径的${target}数值，无法计算同比。`;
      }
      return `${names[metric]}：本次公告未提取到本期（${current}）与${label}（${target}）可核对的${basis}数值，请核对原文。`;
    })
    .join("\n");
}
