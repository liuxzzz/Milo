import type { SmicReport } from "@milo/connectors/smic";
import { asksForExplanation } from "./disclosure-question.js";
import { normalizeSmicQuarter, smicComparisons } from "./smic-comparison.js";
import { smicMetricQuestion, smicPeriods } from "./smic-metrics.js";

const quarters = ["First", "Second", "Third", "Fourth"];
const resultsHeading =
  /^(?:-\s*\d+\s*-\s*)?Summary of (?<quarter>First|Second|Third|Fourth) Quarter (?<year>\d{4}) Operating Results\b/iu;
const marginExplanation =
  /^Gross margin was (?<margin>\d+(?:\.\d+)?)% in (?<current>[1-4]Q\d{2}), compared to (?<priorMargin>\d+(?:\.\d+)?)% in (?<previous>[1-4]Q\d{2}), due to (?<reasons>[a-z][a-z ,'’-]{0,240}) in (?<causePeriod>[1-4]Q\d{2})\.$/iu;
const bullet = /[▪•\uf0a7]/u;
const margin = /毛利率|\bgross margin\b/iu;
const utilization = /利用率|稼[动動]率|\butili[sz]ation\b/iu;
const priorComparison =
  /(?:相比(?:于)?|对比|相较(?:于)?|与|和|较|比|跟)\s*上(?:一|个)?季(?:度)?(?:相比|对比|比较)?|上(?:一|个)?季(?:度)?(?:相比|对比)|\b(?:compared (?:with|to)|relative to|versus|from) (?:the )?(?:last|prior|previous|preceding) quarter\b/giu;
const otherPeriod =
  /同比|去年|上年|上(?:一|个)?季|指引|预计|预[测期]|展望|明年|未来|下季|下个季度|\b(?:yoy|year[- ](?:over|on)[- ]year|last year|forecast|guidance|outlook|(?:next|last|previous|prior) quarter|will|would)\b/iu;
const otherOutcome =
  /股价|股價|市值|营收|营业收入|净利|毛利额|出货量|\b(?:stock|share price|valuation|revenue|net income|gross profit|shipments?)\b/iu;
const causeFollows =
  /因为|由于|源于|归功于|得益于|是否(?:是)?由|是不是由|是由|受(?:到)?|取决于|\b(?:driven by|caused by|due to|because of|attribut(?:ed|able) to|explained by|affected by)\b/iu;
const effectFollows =
  /推动|带动|拉动|驱动(?!因素)|导致|造成|影响|\b(?:drive|drives|drove|cause[ds]?|affect(?:ed|s)?|explain(?:ed|s)?|led to|contribute[ds]? to|impact(?:ed|s)?)\b/iu;
const indirectMargin = /(?:对|对于)\s*(?:本[季度期]的?)?毛利率/u;
const anotherEffect = /(?:对|对于)\s*(?:产能)?利用率/u;
const namedQuarter =
  /第?(?<chinese>[一二三四1234])季(?:度)?|Q(?<digit>[1-4])\b|(?<word>First|Second|Third|Fourth) Quarter/giu;
const datedQuarter = /(?<quarter>[1-4])Q(?<year>\d{2})\b/giu;
const questionBoundary = /[。；;!?！？\n]+/u;
const yearReference = /(?:19|20)\d{2}/gu;

function matchesPeriod(report: SmicReport, question: string) {
  if (otherPeriod.test(question.replace(priorComparison, ""))) {
    return false;
  }
  for (const [year] of question.matchAll(yearReference)) {
    if (Number(year) !== report.year) {
      return false;
    }
  }
  for (const match of question.matchAll(datedQuarter)) {
    const { quarter, year } = match.groups ?? {};
    if (
      Number(quarter) !== report.quarter ||
      Number(year) !== report.year % 100
    ) {
      return false;
    }
  }
  for (const match of normalizeSmicQuarter(question).matchAll(namedQuarter)) {
    const { chinese, digit, word } = match.groups ?? {};
    const quarter = word
      ? quarters.findIndex((q) => q.toLowerCase() === word.toLowerCase()) + 1
      : Number(digit || chinese) || "一二三四".indexOf(chinese ?? "") + 1;
    if (quarter !== report.quarter) {
      return false;
    }
  }
  return true;
}

function asksAboutMargin(question: string) {
  if (!margin.test(question) || otherOutcome.test(question)) {
    return false;
  }
  // Check the direction of a proposed relationship before citing a cause.
  // "Was utilization driven by margin?" asks about a different outcome.
  const passive = causeFollows.exec(question);
  if (passive) {
    return margin.test(question.slice(0, passive.index));
  }
  const active = effectFollows.exec(question);
  if (active) {
    const before = question.slice(0, active.index);
    const after = question.slice(active.index + active[0].length);
    return (
      margin.test(after) ||
      (indirectMargin.test(before) && !anotherEffect.test(before))
    );
  }
  return !utilization.test(question);
}

function marginDirection(change: number) {
  if (change === 0) {
    return "持平";
  }
  return change > 0 ? "上升" : "下降";
}

function findMarginExplanation(report: SmicReport) {
  const { current, previous } = smicPeriods(report);
  for (const [index, page] of report.pages.entries()) {
    const text = page.trim().replace(/\s+/gu, " ");
    const heading = resultsHeading.exec(text)?.groups;
    if (
      heading?.quarter !== quarters[report.quarter - 1] ||
      Number(heading?.year) !== report.year
    ) {
      continue;
    }
    // The PDF flattens the table and several management comments onto one line.
    // Match one actual-results bullet so a neighboring metric cannot supply the cause.
    for (const entry of text.split(bullet).slice(1)) {
      const quote = entry.trim();
      const fields = marginExplanation.exec(quote)?.groups;
      if (
        fields?.current === current &&
        fields.previous === previous &&
        fields.causePeriod === current &&
        fields.reasons
      ) {
        return {
          quote,
          reasons: fields.reasons,
          direction: marginDirection(
            Number(fields.margin) - Number(fields.priorMargin)
          ),
          page: index + 1,
        };
      }
    }
  }
  return null;
}

const translatedFactors: Record<string, string> = {
  "the increase in utilization rate": "产能利用率提高",
  "the product mix change": "产品组合变化",
  "the increase in average selling price": "平均售价提高",
  "the increase of average selling price": "平均售价提高",
};

export function smicExplanation(report: SmicReport, question: string): string {
  const causalQuestions = question
    .split(questionBoundary)
    .filter(asksForExplanation);
  if (
    !(
      smicComparisons(
        report,
        smicMetricQuestion(question, "grossMargin")
      ).includes("quarter") &&
      matchesPeriod(report, question) &&
      causalQuestions.length === 1 &&
      asksAboutMargin(causalQuestions[0] ?? "")
    )
  ) {
    return "本次读取的公告内容不足以确认所问期间和指标之间的因果关系。";
  }
  const evidence = findMarginExplanation(report);
  if (!evidence) {
    return "在本次读取的公告页中，未提取到公司对本季毛利率环比变动的直接解释。单凭指标同时变化无法确认原因。";
  }
  const factors = evidence.reasons
    .toLowerCase()
    .split(" and ")
    .map((factor) => translatedFactors[factor]);
  const known = factors.every(Boolean);
  const parts = [
    known
      ? `公司把本季毛利率环比${evidence.direction}归因于${factors.join("和")}。`
      : `本季毛利率环比${evidence.direction}。公司在季度经营业绩摘要中给出了原因。`,
  ];
  if (
    known &&
    utilization.test(question) &&
    !utilization.test(evidence.reasons)
  ) {
    parts.push(
      "这段解释未将产能利用率列为原因，无法据此确认它对本季毛利率的贡献。"
    );
  }
  if (known && factors.length > 1) {
    parts.push("这段解释未量化各因素的贡献。");
  }
  parts.push(
    `来源：公告第 ${evidence.page} 页，季度经营业绩摘要。原文：“${evidence.quote}”`
  );
  return parts.join("");
}
