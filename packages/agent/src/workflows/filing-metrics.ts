import type { SecFiling } from "@milo/connectors/sec";
import type { WatchMetric, WatchResult } from "@milo/contracts";
import {
  type ComparisonBasis,
  declineOutcome,
  readComparisonBasis,
} from "@milo/domain";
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

const quarterWording =
  /本季|当季|单季|同(?:一)?季|这个季度|季度|第[一二三四1-4]季|\b(?:quarter|quarterly|q[1-4])\b/iu;
const annualWording = /全年|全财年|年度|年报|\b(?:annual|full[- ]year)\b/iu;

const nineMonths = /(?:前|首)[三3]季|[九9]个?月|\b(?:nine|9)[ -]months?\b/iu;
const halfYear =
  /半年|(?:前|首)[两二2]季|[六6]个?月|\b(?:(?:six|6)[ -]months?|half[- ]year)\b/iu;
const cumulative = /年初至今|累计|\b(?:ytd|year[- ]to[- ]date)\b/iu;

function isQuarter(row: Observation) {
  const days = span(row) + 1;
  return days >= 77 && days <= 100;
}

function alignedDate(current: string, prior: string, basis: ComparisonBasis) {
  const end = new Date(current);
  const start = new Date(prior);
  const months =
    (end.getUTCFullYear() - start.getUTCFullYear()) * 12 +
    end.getUTCMonth() -
    start.getUTCMonth();
  const atMonthEnd = (date: Date) =>
    new Date(date.getTime() + dayMs).getUTCDate() === 1;
  if (
    months === (basis === "quarter" ? 3 : 12) &&
    (end.getUTCDate() === start.getUTCDate() ||
      (atMonthEnd(end) && atMonthEnd(start)))
  ) {
    return true;
  }
  // Fiscal calendars can close the same quarter on different calendar dates.
  const days = (end.getTime() - start.getTime()) / dayMs;
  return basis === "quarter"
    ? days === 91 || days === 98
    : days === 364 || days === 371;
}

function matchesDuration(
  row: Observation,
  filing: SecFiling,
  basis: ComparisonBasis,
  question: string
) {
  const days = span(row) + 1;
  if (nineMonths.test(question)) {
    return basis === "year" && days >= 258 && days <= 286;
  }
  if (halfYear.test(question)) {
    return basis === "year" && days >= 168 && days <= 196;
  }
  if (annualWording.test(question)) {
    return basis === "year" && days >= 341 && days <= 386;
  }
  if (cumulative.test(question)) {
    // Elapsed time in the issuer's fiscal year cannot be inferred from an end date alone.
    return false;
  }
  if (basis === "quarter" || quarterWording.test(question)) {
    return isQuarter(row);
  }
  return days >= (annualForm.test(filing.form) ? 341 : 61) && days <= 386;
}

function requestedPeriods(
  rows: Observation[],
  filing: SecFiling,
  duration: boolean,
  basis: ComparisonBasis,
  question: string
) {
  const eligible = uniqueRows(rows).filter(
    (row) => Boolean(row.start) === duration
  );
  const [current] = eligible
    .filter(
      (row) =>
        row.end === filing.reportDate &&
        (!duration || matchesDuration(row, filing, basis, question))
    )
    .sort((a, b) => span(a) - span(b));
  if (!current) {
    return;
  }
  const candidates = eligible.filter((row) => {
    if (!alignedDate(current.end, row.end, basis)) {
      return false;
    }
    if (!(current.start && row.start)) {
      return true;
    }
    if (basis === "quarter") {
      return (
        isQuarter(row) &&
        Date.parse(row.end) + dayMs === Date.parse(current.start)
      );
    }
    return (
      alignedDate(current.start, row.start, "year") &&
      Math.abs(span(current) - span(row)) <= 10
    );
  });
  return {
    current,
    prior: candidates.length === 1 ? candidates[0] : undefined,
  };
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

const comparisonTerms = {
  year: { label: "同比", prior: "上年同期" },
  quarter: { label: "环比", prior: "上一季度" },
} as const;

function readMetric(
  metric: FilingMetric,
  filing: SecFiling,
  facts: Facts,
  question: string,
  basis?: ComparisonBasis
) {
  const spec = indicators[metric];
  const source = observations(facts, spec.tags, filing.accession);
  if (!source) {
    return;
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
      return;
    }
    rows = ratioRows(rows, revenue.entries);
    unit = "%";
    reference = `${source.tag} / ${revenue.tag}`;
  }
  const values = basis
    ? requestedPeriods(rows, filing, spec.duration, basis, question)
    : selectPeriods(rows, filing, spec.duration);
  if (!values) {
    return;
  }
  return { ...values, unit, reference };
}

export function secWatch(
  metric: WatchMetric,
  filing: SecFiling,
  facts: Facts
): WatchResult {
  const scope = annualForm.test(filing.form) ? "年度同比" : "单季同比";
  const values = readMetric(metric, filing, facts, scope, "year");
  const prior = values?.prior;
  const delta = values && prior ? values.current.val - prior.val : undefined;
  return {
    metric,
    outcome: declineOutcome(directionOf(delta)),
    evidence: explainMetric(metric, filing, facts, scope, "year"),
  };
}

function directionOf(delta: number | undefined) {
  if (delta === undefined || !Number.isFinite(delta)) {
    return;
  }
  if (delta === 0) {
    return "flat";
  }
  return delta > 0 ? "up" : "down";
}

function explainMetric(
  metric: FilingMetric,
  filing: SecFiling,
  facts: Facts,
  question: string,
  basis?: ComparisonBasis
) {
  const spec = indicators[metric];
  const terms = basis && comparisonTerms[basis];
  const prefix = terms ? `${terms.label}：` : "";
  const missing = basis
    ? `${prefix}${spec.name}在本次申报中缺少所需期间的可核对数值，请查阅披露原文。`
    : `${spec.name}：本次申报缺少可核对的结构化数值，请查阅披露原文。`;
  const values = readMetric(metric, filing, facts, question, basis);
  if (!values) {
    return missing;
  }
  const { unit, reference } = values;
  const { current, prior } = values;
  const description = `${prefix}${spec.name}（${period(current)}）为 ${formatValue.format(current.val)} ${unit}`;
  if (!prior) {
    const gap = terms
      ? `该申报缺少可核对的${terms.prior}对照。`
      : "该申报缺少可比期数值。";
    return `${description}。${gap}XBRL：${reference}。`;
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
  facts: Facts,
  question = ""
) {
  if (metrics.length === 0) {
    return noSecMetric;
  }
  const { bases } = readComparisonBasis(question);
  return metrics
    .flatMap((metric) =>
      bases.length
        ? bases.map((basis) =>
            explainMetric(metric, filing, facts, question, basis)
          )
        : [explainMetric(metric, filing, facts, question)]
    )
    .join("\n");
}
