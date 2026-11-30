import type { SmicReport } from "@milo/connectors/smic";
import { z } from "zod";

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
  /Gross margin was\s+(?<current>\d+(?:\.\d+)?)%\s+in\s+(?<period>\dQ\d{2}),\s+compared to\s+(?<prior>\d+(?:\.\d+)?)%\s+in\s+(?<previous>\dQ\d{2})/iu;
const revenue =
  /Revenue was\s+\$\s*(?<current>\d[\d,]*(?:\.\d+)?)\s+million\s+in\s+(?<period>\dQ\d{2}),\s+compared to\s+\$\s*(?<prior>\d[\d,]*(?:\.\d+)?)\s+million\s+in\s+(?<previous>\dQ\d{2})/iu;
const usd = /(?:currency figures|amounts).{0,100}US\s+Dollars/iu;
const utilization =
  /Shipment and Utilization\s+(?<period>\dQ\d{2})\s+(?<previous>\dQ\d{2})\s+QoQ\s+\dQ\d{2}\s+YoY\s+Wafer shipments.{0,220}?Utilization rate\s*(?:\(\s*\d+\s*\))?\s+(?<current>\d+(?:\.\d+)?)%\s+(?<prior>\d+(?:\.\d+)?)%/iu;
const fmt = Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
const token = (year: number, quarter: number) =>
  `${quarter}Q${String(year).slice(-2)}`;

export function smicPeriods({ year, quarter }: SmicReport) {
  return {
    current: token(year, quarter),
    previous: quarter > 1 ? token(year, quarter - 1) : token(year - 1, 4),
  };
}

export function matchSmicMetrics(text: string) {
  return smicMetricSchema.options.filter((metric) =>
    interests[metric].test(text)
  );
}

export function smicStatement(report: SmicReport, metric: SmicMetric): string {
  const { pages } = report;
  const matchPattern = { grossMargin: margin, revenue, utilization }[metric];
  const { current: expected, previous: priorPeriod } = smicPeriods(report);
  const inspected = metric === "utilization" ? pages : pages.slice(0, 1);
  for (const [index, text] of inspected.entries()) {
    if (metric === "revenue" && !usd.test(text)) {
      continue;
    }
    const fields = matchPattern.exec(text)?.groups;
    if (
      !fields ||
      fields.period !== expected ||
      fields.previous !== priorPeriod ||
      !fields.current ||
      !fields.prior
    ) {
      continue;
    }
    const difference =
      Number(fields.current.replaceAll(",", "")) -
      Number(fields.prior.replaceAll(",", ""));
    const units = metric === "revenue" ? " 百万美元" : "%";
    const deltaUnits = metric === "revenue" ? units : " 个百分点";
    const change = difference
      ? `环比${difference > 0 ? "增加" : "减少"} ${fmt.format(Math.abs(difference))}${deltaUnits}`
      : "环比持平";
    return `${names[metric]}（${expected}）为 ${fields.current}${units}，上季（${priorPeriod}）为 ${fields.prior}${units}，${change}。来源：公告第 ${index + 1} 页，${metric === "utilization" ? "Shipment and Utilization" : "季度业绩摘要"}。`;
  }
  return `${names[metric]}：本次公告未提取到同时标明本期和上期的可比数值，请核对原文。`;
}
