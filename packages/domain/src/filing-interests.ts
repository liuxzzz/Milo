import { z } from "zod";
import { readComparisonBasis } from "./disclosure-comparison.js";
import {
  requestedSmicCashMetrics,
  unsupportedSmicMetrics,
} from "./smic-cash-profit.js";

// The order of each source's tool options also determines the order of
// evidence when the owner asks about several metrics in one question.
export const secMetricSchema = z.enum([
  "inventory",
  "cash",
  "revenue",
  "operatingCashFlow",
  "grossMargin",
]);
const secInterests = {
  inventory: /库存|存货|inventor(?:y|ies)/iu,
  cash: /现金余额|现金储备|现金及现金等价物|cash (?:balance|reserves?|and cash equivalents)/iu,
  revenue: /营业收入|营收|revenue|\bsales\b/iu,
  operatingCashFlow:
    /经营.{0,6}现金流|营运现金流|operating cash flow|cash flow from operat/iu,
  grossMargin: /毛利率|gross margin/iu,
};

export function matchSecMetrics(question: string) {
  const text = filingSelectionText(question);
  return secMetricSchema.options.filter((metric) =>
    secInterests[metric].test(text)
  );
}

export const smicMetricSchema = z.enum([
  "grossMargin",
  "revenue",
  "utilization",
  "netProfit",
  "operatingCashFlow",
]);
const smicInterests = {
  grossMargin: /毛利率|gross\s+margin/iu,
  revenue: /营收|营业收入|销售收入|revenue|\bsales\b/iu,
  utilization: /产能利用率|利用率|稼动率|稼動率|utili[sz]ation/iu,
};

export function matchSmicMetrics(question: string) {
  const text = filingSelectionText(question);
  const cashMetrics = requestedSmicCashMetrics(text);
  return smicMetricSchema.options.filter((metric) =>
    metric === "netProfit" || metric === "operatingCashFlow"
      ? cashMetrics.includes(metric)
      : smicInterests[metric].test(text)
  );
}

// Keep the same line boundaries as investmentRules. A restriction in M2
// cannot remove a metric selected independently by M1. Within one line,
// resume at a new clause or an explicit positive instruction.
const principle = /[^\r\n\v\f\u0085\u2028\u2029]+/gu;
const endOfObject = /^\s*(?:了|即可|就好)?\s*(?:[，,；;。！？.!?]|$)/u;
const trimSeparators = /^[\s。！？!?，,；;.]+|[\s。！？!?，,；;.]+$/gu;
const separator = /[，,；;。！？.!?]/u;
const englishList =
  /^\s*(?:(?:or|and)\s+)?(?:gross margin|revenue|sales|inventor(?:y|ies)|cash|operating|net|utili[sz]ation|adjusted)\b/iu;
// Match whole instructions before the positive verb inside them. “不要只看”
// expands the selection; “不低于” and “是否下降” are not commands.
const inclusiveChinese =
  /不(?:要|用|必|是|需(?:要)?)?(?:只|仅仅?|单)(?:是|要)?(?:看|关注|核对|跟踪)?|(?:别|不要|不能|不可|切勿)忽略/u;
const inclusiveEnglish =
  /\b(?:do not|don['’]t|not)\s+(?:(?:look|focus)\s+)?(?:only|just|ignore|exclude|skip)\b/u;
const excludeChinese =
  /(?<!要)(?:不(?:再|用|要|需要|必|想|打算)?|无需|(?<![分特个识区])别|勿)再?(?:重点)?(?:看(?!好)|关注|核对|跟踪|追踪|考虑|检查|分析|比较|查看|查阅|查|选|包含|包括|提及)|忽略|排除|跳过|剔除|而非/u;
const rejectObject =
  /(?<!要)(?:不要|不是)(?=毛利率|营收|营业收入|销售收入|产能|利用率|存货|库存|现金|经营|净利|合并|归母|扣非|自由现金流)/u;
const excludeEnglish =
  /\b(?:do not|don['’]t|no longer|stop)\s+(?:look(?:ing)?\s+(?:at|for)|focus(?:ing)?\s+on|check(?:ing)?|track(?:ing)?|watch(?:ing)?|monitor(?:ing)?|follow(?:ing)?|review(?:ing)?|include|use|consider)\b/u;
const rejectEnglish =
  /\b(?:ignore|exclude|skip|omit|excluding|instead of|rather than|not\s+(?:on\s+)?(?=(?:the\s+)?(?:gross|revenue|sales|inventor|cash|operating|net|utili[sz]ation|adjusted)))\b/u;
const switchChinese =
  /(?:只(?:要|需|想)?|仅(?:仅|需|想)?|改(?:成|为)?)(?:看|关注|核对|跟踪|查看|查|考虑|分析|选)|换成|改成|改为/u;
const switchEnglish =
  /\b(?:only\s+(?!if\b)|instead\s+(?=look|check|focus|track|review))\b/u;
const include =
  /关注|核对|跟踪|追踪|看|检查|分析|考虑|而是|\b(?:check|track|review|focus on|look at|monitor|watch|include|follow)\b/u;
const boundary = /[。！？!?，；;]|[.,](?!\d)/u;

function commandGroup(name: string, ...patterns: RegExp[]) {
  return `(?<${name}>${patterns.map((p) => p.source).join("|")})`;
}
const command = new RegExp(
  [
    commandGroup("keep", inclusiveChinese, inclusiveEnglish),
    commandGroup(
      "exclude",
      excludeChinese,
      rejectObject,
      excludeEnglish,
      rejectEnglish
    ),
    commandGroup("only", switchChinese, switchEnglish),
    commandGroup("include", include),
    commandGroup("boundary", boundary),
  ].join("|"),
  "giu"
);

const indicators = [
  ...Object.values(secInterests),
  ...Object.values(smicInterests),
];
function mentionsMetric(text: string) {
  return (
    indicators.some((pattern) => pattern.test(text)) ||
    requestedSmicCashMetrics(text).length > 0 ||
    unsupportedSmicMetrics(text).length > 0
  );
}

// A phrase such as “营收只看同比” selects a comparison basis, not
// a replacement metric. Consider only its own clause.
function comparisonOnly(tail: string) {
  const [clause = ""] = tail.split(separator, 1);
  return (
    readComparisonBasis(clause).bases.length > 0 && !mentionsMetric(clause)
  );
}

function action(match: RegExpMatchArray, tail: string, excluded: boolean) {
  const { groups } = match;
  if (
    groups?.exclude ||
    (excluded && match[0] === "," && englishList.test(tail))
  ) {
    return "exclude";
  }
  if (groups?.only && !comparisonOnly(tail)) {
    return "switch";
  }
  return groups?.boundary ? "boundary" : "include";
}

// A later correction can withdraw a previous choice on the same line.
// Remove its comparison along with it, keeping other list items intact.
const listBreak = /(?<separator>[，,、；;。！？!?]|以及|和|与|\band\b)/iu;
function appendSpan(prior: string, span: string, excluded: boolean) {
  if (!excluded) {
    return prior + span;
  }
  if (!(prior && span)) {
    return prior;
  }
  const removed = indicators.filter((pattern) => pattern.test(span));
  const cash = requestedSmicCashMetrics(span);
  if (!(removed.length || cash.length)) {
    return prior;
  }
  return prior
    .split(listBreak)
    .filter(
      (item) =>
        !(
          removed.some((pattern) => pattern.test(item)) ||
          (cash.length &&
            requestedSmicCashMetrics(item).some((metric) =>
              cash.includes(metric)
            ))
        )
    )
    .join("");
}

function selectLine(line: string) {
  let selected = "";
  let offset = 0;
  let clause = 0;
  let excluded = false;
  let changed = false;
  for (const match of line.matchAll(command)) {
    const [word] = match;
    selected = appendSpan(selected, line.slice(offset, match.index), excluded);
    offset = match.index + word.length;
    const tail = line.slice(offset);
    const kind = action(match, tail, excluded);
    if (kind === "exclude") {
      // In “毛利率不看，核对营收” the command follows its object.
      if (endOfObject.test(tail)) {
        selected = selected.slice(0, clause);
      }
      changed = true;
      excluded = true;
    } else if (kind === "switch") {
      if (mentionsMetric(selected)) {
        selected = "";
        clause = 0;
      }
      changed = true;
      excluded = false;
    } else {
      excluded = false;
      selected += word;
      if (kind === "boundary") {
        clause = selected.length;
      }
    }
  }
  if (!changed) {
    return line;
  }
  selected = appendSpan(selected, line.slice(offset), excluded);
  return selected.replace(trimSeparators, "");
}

export function filingSelectionText(text: string) {
  return text.replace(principle, selectLine);
}
