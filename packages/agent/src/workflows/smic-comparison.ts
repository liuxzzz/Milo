import type { SmicReport } from "@milo/connectors/smic";

import { type ComparisonBasis, readComparisonBasis } from "@milo/domain";

const outsideQuarter =
  /全年|年度|年报|财年|整年|今年(?!第?[一二三四1-4]季)|本年(?!第?[一二三四1-4]季)|历年|历季|前几年|年初至今|年化|累计|累計|半年|多季|过去.{0,5}[季年]|近[两二三四五十\d]+[季年]|上月|上(?:一|个)?季|前年|去年|上年|两年前|预算|行业|同业|同行|指引|预期|预计|预测|展望|上半年|下半年|\b(?:annual(?:ly|ized)?|yearly|full[- ]year|fiscal year|calendar year|year[- ]to[- ]date|ytd|ttm|this year|past (?:three|two|four|five|\d+) (?:years|quarters)|budget|trailing|fy\s*\d*|half[- ]year|h[12]|multi[- ]year|month|peer[s]?|industry|benchmark|forecast|guidance|outlook|(?:last|previous|prior) (?:year|quarter))\b/iu;
const previousRelease = /比上次/gu;
const latestQuarterThisYear =
  /[今本]年的?(?:最新|最近)的?(?:一(?:个)?)?季(?:度)?/gu;
const shanghaiYear = new Intl.DateTimeFormat("en", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
});
const unspecifiedComparison =
  /同比例|相较|相比|相對|相对|对比|對比|比起|对照|比较|与.{1,24}比|(?:毛利率|利用率|稼动率|营收|收入)比|\b(?:compar(?:ed|e|ison)|against|versus|vs\.?)\b/iu;
const explicitDate = /(?:19|20)\d{2}|\bQ[1-4]\b|[一二三四]季度/iu;
const yearRef = /(?:19|20)\d{2}/gu;
const quarterRef =
  /(?<short>[1-4])Q(?<year>\d{2})\b|Q(?<digit>[1-4])\b|第?(?<cn>[一二三四1-4])季(?:度)?|(?<word>first|second|third|fourth)[- ]quarter/giu;
const ordinals = ["first", "second", "third", "fourth"];

// In “最新一季” the number counts quarters. A separate “第一季” still names Q1.
export function normalizeSmicQuarter(text: string) {
  return text.replace(/(?:最新的?|最近的?|这)一(?:个)?季(?:度)?/gu, "本季");
}

function namedPeriodsMatch(
  report: SmicReport,
  text: string,
  year: boolean,
  quarter: boolean
) {
  const years = new Set(
    Array.from(text.matchAll(yearRef), ([value]) => Number(value))
  );
  const quarters = new Set<number>();
  for (const match of normalizeSmicQuarter(text).matchAll(quarterRef)) {
    const g: Partial<Record<string, string>> = match.groups ?? {};
    const value = g.word
      ? ordinals.indexOf(g.word.toLowerCase()) + 1
      : Number(g.digit || g.short || g.cn) ||
        "一二三四".indexOf(g.cn ?? "") + 1;
    quarters.add(value);
    if (g.year) {
      years.add(2000 + Number(g.year));
    }
  }
  if (years.size && !(quarters.size && years.has(report.year))) {
    return false;
  }
  const previousQuarter = report.quarter === 1 ? 4 : report.quarter - 1;
  return (
    (!quarters.size || quarters.has(report.quarter)) &&
    [...quarters].every(
      (q) => q === report.quarter || (quarter && q === previousQuarter)
    ) &&
    [...years].every(
      (y) =>
        y === report.year ||
        ((year || (quarter && report.quarter === 1)) && y === report.year - 1)
    )
  );
}

export function outsideSmicQuarter(text: string) {
  return outsideQuarter.test(
    readComparisonBasis(text).remainder.replace(latestQuarterThisYear, "本季")
  );
}

export function hasSmicPeriod(text: string) {
  return (
    readComparisonBasis(text).bases.length > 0 ||
    outsideQuarter.test(text) ||
    unspecifiedComparison.test(text) ||
    explicitDate.test(normalizeSmicQuarter(text))
  );
}

export function smicComparisons(
  report: SmicReport,
  question: string
): ComparisonBasis[] {
  // Every SMIC release in this feed covers a quarter.
  const { bases, remainder: periodText } = readComparisonBasis(
    question.replace(previousRelease, "环比")
  );
  const remainder = periodText.replace(latestQuarterThisYear, "本季");
  if (
    (remainder !== periodText &&
      report.year !== Number(shanghaiYear.format(new Date()))) ||
    outsideQuarter.test(remainder) ||
    !namedPeriodsMatch(
      report,
      remainder,
      bases.includes("year"),
      bases.includes("quarter")
    )
  ) {
    return [];
  }
  if (bases.length) {
    return bases;
  }
  return unspecifiedComparison.test(remainder) ? [] : ["quarter"];
}
