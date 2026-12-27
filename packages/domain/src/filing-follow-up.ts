import {
  type ComparisonBasis,
  readComparisonBasis,
} from "./disclosure-comparison.js";

const metrics = {
  grossMargin: { label: "毛利率", english: "gross margin" },
  utilization: { label: "产能利用率", english: "capacity utilization" },
  revenue: { label: "营业收入", english: "revenue" },
  inventory: { label: "存货", english: "inventory" },
  cash: { label: "现金及现金等价物", english: "cash and cash equivalents" },
  netProfit: { label: "合并本期净利润", english: "consolidated net profit" },
  operatingCashFlow: {
    label: "经营活动现金流量净额",
    english: "operating cash flow",
  },
} as const;

type FilingMetric = keyof typeof metrics;

export function filingMetricLabel(metric: FilingMetric) {
  return metrics[metric].label;
}

export interface FollowUpMetricCandidate {
  bases: ComparisonBasis[];
  label: string;
  metric: FilingMetric;
  periods: string[];
}

export type FollowUpGrounding =
  | { kind: "unchanged"; question: string }
  | {
      candidate: FollowUpMetricCandidate;
      kind: "resolved";
      question: string;
      resolvedQuestion: string;
    }
  | {
      candidates: FollowUpMetricCandidate[];
      kind: "clarify";
      message: string;
      question: string;
    };

interface PriorFilingEvidence {
  followUpSummary?: string | null | undefined;
  summary: string;
  watch?: { evidence: string } | undefined;
}

const labels = new Map<string, FilingMetric>(
  (Object.keys(metrics) as FilingMetric[]).map((metric) => [
    metrics[metric].label,
    metric,
  ])
);
labels.set("营收", "revenue");

// Both filing sources publish one deterministic numeric observation per line. A
// quoted management explanation, a thesis, or a missing-data note is not one.
const observationLine =
  /^(?:(?<comparison>同比|环比)[：:]\s*)?(?<label>毛利率|产能利用率|存货|营收|营业收入|现金及现金等价物|合并本期净利润|经营活动现金流量净额)（(?<period>[1-4]Q\d{2}|\d{4}-\d{2}-\d{2}(?: 至 \d{4}-\d{2}-\d{2})?)）为\s*-?\d[\d,]*(?:\.\d+)?\s*(?<unit>%|百万美元|[A-Z]{3})(?=[，。]|$)/u;
const smicComparison =
  /^，(?<prior>上季|去年同期)（[1-4]Q\d{2}）为\s*-?\d[\d,]*(?:\.\d+)?\s*(?:%|百万美元)，(?<basis>环比|同比)(?:增加|减少|持平)/u;
const secComparison =
  /^。与披露中的 \d{4}-\d{2}-\d{2}(?: 至 \d{4}-\d{2}-\d{2})?（-?\d[\d,]*(?:\.\d+)?\s+(?:%|[A-Z]{3})）相比，(?:增加|减少|持平)/u;
const lineBreak = /\r?\n/u;
const smicPeriod = /^[1-4]Q\d{2}$/u;

function verifiedBasis(
  trailing: string,
  prefix?: string
): ComparisonBasis | undefined {
  const pair = smicComparison.exec(trailing)?.groups;
  if (pair?.prior === "上季" && pair.basis === "环比") {
    return "quarter";
  }
  if (pair?.prior === "去年同期" && pair.basis === "同比") {
    return "year";
  }
  if (prefix && secComparison.test(trailing)) {
    return prefix === "同比" ? "year" : "quarter";
  }
}

function readObservation(line: string) {
  const item = observationLine.exec(line);
  if (!item?.groups) {
    return;
  }
  const { label, period, unit, comparison } = item.groups;
  const metric = labels.get(label ?? "");
  if (!(metric && period && label)) {
    return;
  }
  const ratio = metric === "grossMargin" || metric === "utilization";
  if (ratio !== (unit === "%")) {
    return;
  }
  const basis = verifiedBasis(
    line.slice(item[0].length),
    smicPeriod.test(period) ? undefined : comparison
  );
  return { metric, label, period, basis };
}

function evidenceCandidates(evidence?: PriorFilingEvidence | null) {
  const candidates = new Map<FilingMetric, FollowUpMetricCandidate>();
  const summaries = [
    evidence?.summary,
    evidence?.followUpSummary,
    evidence?.watch?.evidence,
  ];
  for (const summary of summaries) {
    if (!summary || summary.includes("模型选取的间接线索")) {
      continue;
    }
    for (const raw of summary.split(lineBreak)) {
      const observation = readObservation(raw.trim());
      if (!observation) {
        continue;
      }
      const { metric, label, period, basis } = observation;
      const candidate: FollowUpMetricCandidate = candidates.get(metric) ?? {
        metric,
        label,
        periods: [],
        bases: [],
      };
      if (!candidate.periods.includes(period)) {
        candidate.periods.push(period);
      }
      if (basis && !candidate.bases.includes(basis)) {
        candidate.bases.push(basis);
      }
      candidates.set(metric, candidate);
    }
  }
  return [...candidates.values()];
}

const reference =
  /(?:这|那)(?:一?[项个]|条|一)?(?:财务|经营)?(?:指标|数值|比率)|(?:该|上述|前述|上次(?:提到|核对|查到)?的)(?:项)?(?:财务|经营)?指标|\b(?:this|that|the same|the above|the previous|the preceding|the) (?:financial |operating )?(?:metric|indicator|measure|figure|ratio|number|kpi)\b/giu;
const english = /[a-z]/iu;
const namedIndicator =
  /毛利率|毛利额|利用率|稼[动動]率|存货|库存|现金|营收|营业收入|销售收入|净利|市盈率|股价|利润|出货量|平均售价|折旧|费用|资本开支|\b(?:gross (?:margin|profit)|utili[sz]ation|inventor(?:y|ies)|cash|revenue|sales|net income|profit|capex|stock price|earnings per share|eps|depreciation|shipments?)\b/iu;
const coordinated =
  /^(?:和|与|跟|以及|、|或者|或是)\s*(?!环比|同比|上[期年季]|去年|前[期季]|过去)|^\s+(?:and|or)\s+(?!(?:quarter|year)[- ]|qoq|yoy|last|prior|previous|this (?:quarter|year))\S/iu;
const periodSpecified =
  /上次|上期|本期|上季|本季|同季|上年|去年|今年|年初|年度|全年|年末|季度|第[一二三四]季|季度末|月末|预算|预期|目标|门槛|高于|低于|超过|相较|相比|比较|对比|[<>≤≥]|\b(?:previous|prior|last|current|next|this) (?:quarter|year|period|report)|\b(?:as of|since|versus|compare[ds]?|annual(?:ly)?|fiscal|yearly|ytd|budget|target|threshold|above|below|more than|less than|over \d|under \d|q[1-4]|fy\d*)\b|(?:19|20)\d{2}/iu;
// A future filing is the trigger for an observation, not its comparison period.
const nextRelease = /下(?:一|个)?季(?:度)?|\bnext quarter\b/giu;
const forecastOrFutureBaseline =
  /预测|预计|展望|将会|能否预测|(?:较|比|对比|相比)下(?:一|个)?季|\b(?:predict|forecast|expect(?:ed)?|will|would|could|versus|against|compared (?:with|to)|than)\b/iu;
const trailingPunctuation = /[?!.。？！]+$/u;

export function resolveFollowUpMetric(
  question: string,
  candidate: FollowUpMetricCandidate
): string {
  const match = question.match(reference)?.[0];
  if (!match) {
    return question;
  }
  const useEnglish = english.test(match);
  const name = useEnglish ? metrics[candidate.metric].english : candidate.label;
  const resolved = question.replace(
    reference,
    (text: string, index: number) => {
      if (useEnglish && index === 0 && text[0] === text[0]?.toUpperCase()) {
        return name.charAt(0).toUpperCase() + name.slice(1);
      }
      return name;
    }
  );
  if (
    !candidate.bases.length ||
    readComparisonBasis(question).bases.length ||
    forecastOrFutureBaseline.test(question) ||
    periodSpecified.test(question.replace(nextRelease, ""))
  ) {
    return resolved;
  }
  const description = useEnglish
    ? { year: "year over year", quarter: "quarter over quarter" }
    : { year: "同比", quarter: "环比" };
  const comparisons = candidate.bases
    .map((basis) => description[basis])
    .join(useEnglish ? " and " : "和");
  const suffix = useEnglish ? ` (${comparisons})` : `（${comparisons}）`;
  const punctuation = trailingPunctuation.exec(resolved)?.[0] ?? "";
  return `${resolved.slice(0, resolved.length - punctuation.length)}${suffix}${punctuation}`;
}

export function groundFilingFollowUp(
  question: string,
  evidence?: PriorFilingEvidence | null
): FollowUpGrounding {
  const referenceIndex = question.search(reference);
  if (referenceIndex < 0) {
    return { kind: "unchanged", question };
  }
  const candidates = evidenceCandidates(evidence);
  const otherWords = question.replace(reference, "");
  const referenced = question.match(reference)?.[0] ?? "";
  const namesAnother =
    namedIndicator.test(otherWords) ||
    coordinated.test(question.slice(referenceIndex + referenced.length));
  const [candidate] = candidates;
  if (candidate && candidates.length === 1 && !namesAnother) {
    return {
      kind: "resolved",
      question,
      candidate,
      resolvedQuestion: resolveFollowUpMetric(question, candidate),
    };
  }
  if (namesAnother) {
    return {
      kind: "clarify",
      question,
      candidates,
      message: "问题还提到了其他对象。请把所指的指标写明，再核对它们的关系。",
    };
  }
  const message = candidates.length
    ? `上次这份披露核对了${candidates.map(({ label }) => label).join("、")}。请写明这次要复查哪一项。`
    : "上次这份披露中缺少可用来确认所指指标的数值，请写明要复查的指标。";
  return { kind: "clarify", question, candidates, message };
}
