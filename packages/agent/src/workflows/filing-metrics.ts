import type { SecFiling } from "@milo/connectors/sec";
import { z } from "zod";

export const metricSchema = z.enum([
  "inventory",
  "cash",
  "revenue",
  "operatingCashFlow",
  "grossMargin",
]);
export const secCatalog = {
  schema: metricSchema,
  description:
    'Read indicators from the selected filing. The only argument is metrics, an array of indicator names. Use inventory for inventories, cash for cash balances, revenue for reported sales, operatingCashFlow for operating cash flow and grossMargin for gross profit margin. Example: {"metrics":["inventory"]}. If no indicator applies, use {"metrics":[]}.',
};
export type FilingMetric = z.infer<typeof metricSchema>;
type Facts = Record<string, Record<string, unknown>>;

const indicators = {
  inventory: {
    name: "存货",
    match: /库存|存货|inventor(?:y|ies)/iu,
    tags: ["us-gaap.InventoryNet", "ifrs-full.Inventories"],
    duration: false,
  },
  cash: {
    name: "现金及现金等价物",
    match:
      /现金余额|现金储备|现金及现金等价物|cash (?:balance|reserves?|and cash equivalents)/iu,
    tags: [
      "us-gaap.CashAndCashEquivalentsAtCarryingValue",
      "ifrs-full.CashAndCashEquivalents",
    ],
    duration: false,
  },
  revenue: {
    name: "营业收入",
    match: /营业收入|营收|revenue|\bsales\b/iu,
    tags: [
      "us-gaap.RevenueFromContractWithCustomerExcludingAssessedTax",
      "us-gaap.Revenues",
      "us-gaap.SalesRevenueNet",
      "ifrs-full.Revenue",
    ],
    duration: true,
  },
  operatingCashFlow: {
    name: "经营活动现金流量净额",
    match:
      /经营.{0,6}现金流|营运现金流|operating cash flow|cash flow from operat/iu,
    tags: [
      "us-gaap.NetCashProvidedByUsedInOperatingActivities",
      "ifrs-full.CashFlowsFromUsedInOperatingActivities",
    ],
    duration: true,
  },
  grossMargin: {
    name: "毛利率",
    match: /毛利率|gross margin/iu,
    tags: ["us-gaap.GrossProfit", "ifrs-full.GrossProfit"],
    duration: true,
  },
} as const;

export function matchMetrics(question: string): FilingMetric[] {
  return metricSchema.options.filter((metric) =>
    indicators[metric].match.test(question)
  );
}

const factSchema = z.object({
  accn: z.string(),
  end: z.iso.date(),
  start: z.iso.date().optional(),
  val: z.number(),
});
type Observation = z.infer<typeof factSchema>;
const unitsSchema = z.object({
  units: z.record(z.string(), z.array(z.unknown())),
});
const currencyUnit = /^[A-Z]{3}$/u;
const annualForm = /^(?:10-K|20-F|40-F)/u;
const dayMs = 86_400_000;

function observations(
  facts: Facts,
  tags: readonly string[],
  accession: string
): { tag: string; unit: string; entries: Observation[] } | undefined {
  for (const tag of tags) {
    const [taxonomy, concept] = tag.split(".");
    const result = unitsSchema.safeParse(
      facts[taxonomy ?? ""]?.[concept ?? ""]
    );
    if (!result.success) {
      continue;
    }
    for (const [unit, rows] of Object.entries(result.data.units)) {
      if (!currencyUnit.test(unit)) {
        continue;
      }
      const entries = rows.flatMap((raw) => {
        if (
          !raw ||
          typeof raw !== "object" ||
          !("accn" in raw) ||
          raw.accn !== accession
        ) {
          return [];
        }
        const parsed = factSchema.safeParse(raw);
        return parsed.success ? [parsed.data] : [];
      });
      if (entries.length) {
        return { tag, unit, entries };
      }
    }
  }
}

function span(row: Observation) {
  return row.start ? (Date.parse(row.end) - Date.parse(row.start)) / dayMs : 0;
}

function uniqueRows(entries: Observation[]) {
  const byPeriod = new Map<string, Observation | null>();
  for (const row of entries) {
    const key = `${row.start ?? ""}/${row.end}`;
    const previous = byPeriod.get(key);
    if (previous === undefined || previous?.val === row.val) {
      byPeriod.set(key, row);
    } else {
      byPeriod.set(key, null);
    }
  }
  return Array.from(byPeriod.values()).filter((row) => row !== null);
}

function selectPeriods(
  rows: Observation[],
  filing: SecFiling,
  duration: boolean
) {
  const eligible = uniqueRows(rows).filter(
    (row) => Boolean(row.start) === duration
  );
  const annual = annualForm.test(filing.form);
  const [current] = eligible
    .filter(
      (row) =>
        row.end === filing.reportDate &&
        (!duration || (span(row) >= (annual ? 340 : 60) && span(row) <= 385))
    )
    .sort((a, b) => span(a) - span(b));
  if (!current) {
    return;
  }
  const [prior] = eligible
    .filter((row) => {
      if (row.end >= current.end) {
        return false;
      }
      if (!duration) {
        return true;
      }
      const apart = (Date.parse(current.end) - Date.parse(row.end)) / dayMs;
      return (
        apart >= 350 &&
        apart <= 380 &&
        Math.abs(span(current) - span(row)) <= 10
      );
    })
    .sort((a, b) => b.end.localeCompare(a.end));
  return { current, prior };
}

function ratioRows(profits: Observation[], revenues: Observation[]) {
  const denominators = new Map(
    uniqueRows(revenues).map((row) => [`${row.start}/${row.end}`, row.val])
  );
  return profits.flatMap((row) => {
    const revenue = denominators.get(`${row.start}/${row.end}`);
    return revenue && revenue > 0
      ? [{ ...row, val: (row.val / revenue) * 100 }]
      : [];
  });
}

const formatValue = Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
const period = (row: Observation) =>
  row.start ? `${row.start} 至 ${row.end}` : row.end;

function explainMetric(metric: FilingMetric, filing: SecFiling, facts: Facts) {
  const spec = indicators[metric];
  const source = observations(facts, spec.tags, filing.accession);
  const missing = `${spec.name}：本次申报缺少可核对的结构化数值，请查阅披露原文。`;
  if (!source) {
    return missing;
  }
  let { entries: rows } = source;
  let { unit } = source;
  let { tag: reference } = source;
  if (metric === "grossMargin") {
    const revenue = observations(
      facts,
      indicators.revenue.tags,
      filing.accession
    );
    if (
      !revenue ||
      source.unit !== revenue.unit ||
      source.tag.split(".")[0] !== revenue.tag.split(".")[0]
    ) {
      return missing;
    }
    rows = ratioRows(rows, revenue.entries);
    unit = "%";
    reference = `${source.tag} / ${revenue.tag}`;
  }
  const values = selectPeriods(rows, filing, spec.duration);
  if (!values) {
    return missing;
  }
  const { current, prior } = values;
  const description = `${spec.name}（${period(current)}）为 ${formatValue.format(current.val)} ${unit}`;
  if (!prior) {
    return `${description}。该申报缺少可比期数值。XBRL：${reference}。`;
  }
  const delta = current.val - prior.val;
  const change =
    delta === 0
      ? "持平"
      : `${delta > 0 ? "增加" : "减少"} ${formatValue.format(Math.abs(delta))} ${unit === "%" ? "个百分点" : unit}`;
  return `${description}。与披露中的 ${period(prior)}（${formatValue.format(prior.val)} ${unit}）相比，${change}。XBRL：${reference}。`;
}

export const noSecMetric =
  "已找到相关公司的新披露。当前没有可自动核对委托问题的指标，需阅读原文判断。";

export function explainFiling(
  metrics: FilingMetric[],
  filing: SecFiling,
  facts: Facts
) {
  if (metrics.length === 0) {
    return noSecMetric;
  }
  return metrics
    .map((metric) => explainMetric(metric, filing, facts))
    .join("\n");
}
