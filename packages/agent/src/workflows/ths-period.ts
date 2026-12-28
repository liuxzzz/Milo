import type { ThsHistoryAccount } from "@milo/contracts";
import { z } from "zod";
import { type Period, reviewPeriod } from "./review-period.js";

// Match only the time expression. Passing the entire question to reviewPeriod
// would conflate two dates joined by “和” with one continuous date range.
const term =
  /(?<![#\w.])(?:\d{4}[-/]\d{1,2}(?:[-/]\d{1,2}[日号]?)?(?!\d)|(?:\d{4}年|今年|去年)?\d{1,2}月(?:\d{1,2}(?:[日号]|(?!\d)))?|(?:\d{4}年?|今年|去年)?(?:第?[一二三四1-4]季度|Q[1-4](?!\w)))|(?:过去|最近|近)\s*\d{1,4}\s*天|年初至今|(?:(?<![#\w.])\d{4}年|今年|去年)(?:度|\s*(?:的\s*)?(?:全年|一?整年))?|上[上一]?个?(?:周|星期|月|季度?)|本季度?|这个?季度|本月|这个?月|本周|这周|这个星期|今天|今日|昨天|昨日/iu;
const malformedPrevious =
  /上\s*上\s*[上一]\s*个?(?:周|星期|月|季)|上\s+[上一]个?(?:周|星期|月|季)/u;
const unsupported =
  /(?:最近|过去|[前近上下本这明几哪半两一二三四五六七八九十\d])[\d几一二三四五六七八九十两半个]{0,5}(?:星期|周|季|月|年|天|交易日)|\d[日号]|(?<!\w)\d{1,4}[-/]\d|[年月][底初末]|[上中下]旬|明天|前天|后天|[上下]半年|季度|(?:^|[^\w])Q\d/iu;
const comparison = /同比|环比|同期|相比|对比|比较|所选月|选中月|当月|该月/u;
const dateSpaces = /(?<=\d)\s+(?=[年月日号])|(?<=[年月])\s+(?=\d)/gu;
const reference =
  /#[\w.-]+|(?<!\w)(?:(?:SH|SZ|BJ|HK)[.-]?\d{4,6}|\d{4,6}\.[A-Z]+|\d{5,6})(?!\w)/giu;
const separator = /^\s*(?:起?[到至]|~|～|—|–|-)\s*/u;
const shortEnd = /^(?:\d{1,2}[-/])?\d{1,2}(?:[日号]|(?![\d年月/-]))/u;
const singleDay = /月\d|\d{4}[-/]\d{1,2}[-/]|[今昨][日天]/u;
const isoMonth = /^(?<year>\d{4})[-/](?<month>\d{1,2})$/u;
const yearless = /^(?:\d{1,2}月|第?[一二三四1-4]季度|Q[1-4])/iu;
const toNow = /^(?:今天|今日|现在|今(?!年))/u;
const before = /(?:截止|截至|到|至|自从|从|自)\s*$/u;
const after =
  /^\s*(?:[之以]?[前后]|开始|结束|上旬|中旬|下旬|初|底|末|以来|至|到|[~～—–-])/u;
const weekday =
  /(?:周|星期)\s*[一二三四五六日天](?=$|[\s呢的，？?。盈赚亏收交易清主股基])/u;
const prefix = /(?:自从|从|在|于|自)\s*$/u;
const suffix = /^\s*(?:期间|之间|之内|内)?的?\s*/u;
const endsInCode = /\w$/u;
const startsInCode = /^\w/u;
const date = z.iso.date();
const hint =
  "请指定一个明确的日期或连续区间，例如「上周」或「2026-11-28 到 2026-12-07」。";
const future = "无法查询未来日期，请选截至今天的期间。";

// 年度 can be a year suffix or part of a security label, as in 度量科技
// following "2025年". Keep the original question for later name lookup.
const wholeYear = /年度|全年|一?整年/u;
const yearName = /年度|全年|一?整年|^度/u;
const asciiLower = /[a-z]/gu;
const namePart = /[\p{L}\p{N}]{2}/u;
export function dateLikeSecurityNames(
  question: string,
  books: ThsHistoryAccount[]
) {
  const annual = wholeYear.test(question);
  if (!(annual || unsupported.test(question))) {
    return [];
  }
  const names = new Set<string>();
  const input = question.toUpperCase();
  function collect(rows: { name: string | null }[]) {
    for (const { name } of rows) {
      if (
        !(name && (unsupported.test(name) || (annual && yearName.test(name))))
      ) {
        continue;
      }
      const label = name.toUpperCase();
      if (
        input.includes(label) &&
        namePart.test(label.replace(unsupported, " ").replace(yearName, " "))
      ) {
        names.add(label);
      }
    }
  }
  for (const book of books) {
    collect(book.transactions);
    collect(book.cleared ?? []);
    collect(book.attribution?.items ?? []);
  }
  return [...names].sort((a, b) => b.length - a.length);
}

function unsupportedPeriod(text: string, names: readonly string[]) {
  let rest = names.length ? text.toUpperCase() : text;
  for (const name of names) {
    rest = rest.replaceAll(name, " ");
  }
  return unsupported.test(rest);
}

function previousPeriod(value: string, today: string) {
  let unit = "上周";
  if (value.includes("季")) {
    unit = "上季度";
  } else if (value.endsWith("月")) {
    unit = "上个月";
  }
  const previous = reviewPeriod(unit, today);
  // Anchor on the previous period's first day so month length, leap days
  // and week/year boundaries follow the same rules as the monthly review.
  if (value.startsWith("上上") && previous && typeof previous !== "string") {
    return reviewPeriod(unit, previous.start);
  }
  return previous;
}

function parseTerm(value: string, today: string, year = today.slice(0, 4)) {
  const input = value
    .replace(isoMonth, "$<year>年$<month>月")
    .replace("昨日", "昨天")
    .replace("今日", "今天")
    .replace("去年", `${Number(today.slice(0, 4)) - 1}年`)
    .replace("今年", `${today.slice(0, 4)}年`);
  const dated = yearless.test(input) ? `${year}年${input}` : input;
  const parsed = value.startsWith("上")
    ? previousPeriod(value, today)
    : reviewPeriod(dated, today);
  if (!parsed || typeof parsed === "string") {
    return hint;
  }
  if (parsed.start > today) {
    return future;
  }
  return { start: parsed.start, end: parsed.end > today ? today : parsed.end };
}

function rangeEnd(rest: string, first: Period, daily: boolean, today: string) {
  const now = toNow.exec(rest);
  if (now) {
    return { length: now[0].length, end: today };
  }
  const next = term.exec(rest);
  if (next?.index === 0) {
    const parsed = parseTerm(next[0], today, first.start.slice(0, 4));
    if (typeof parsed === "string") {
      return parsed;
    }
    if (daily !== singleDay.test(next[0]) || parsed.start < first.start) {
      return hint;
    }
    return { length: next[0].length, end: parsed.end };
  }
  const short = shortEnd.exec(rest);
  if (!(daily && short)) {
    return hint;
  }
  const span = reviewPeriod(`${first.start} 到 ${short[0]}`, today);
  if (!span || typeof span === "string") {
    return hint;
  }
  return span.end > today ? future : { length: short[0].length, end: span.end };
}

export const specifyYears = "请写明两个年份，例如「2025年12月和2026年1月」。";
const explicitYear = /^(?:今年|去年|\d{4}(?:年|[-/]|Q))/iu;
const january = /^0?1月/u;

function expression(question: string, names: readonly string[] = []) {
  const input = question.replace(dateSpaces, "");
  // Keep offsets into input while ignoring references such as #2026-12.
  // The directory stores uppercase labels. Fold ASCII without changing offsets.
  let masked = names.length
    ? input.replace(asciiLower, (c) => c.toUpperCase())
    : input;
  for (const name of names) {
    if (yearName.test(name)) {
      masked = masked.replaceAll(name, "·".repeat(name.length));
    }
  }
  masked = masked.replace(reference, (ref) => "_".repeat(ref.length));
  return { input, masked, match: term.exec(masked) };
}

export function hasExplicitYear(question: string) {
  return explicitYear.test(expression(question).match?.[0] ?? "");
}

export function parseThsPeriod(
  question: string,
  today: string,
  names: readonly string[] = [],
  preceding?: Period
): (Period & { text: string }) | string | undefined {
  const { input, masked, match } = expression(question, names);
  if (!match) {
    return unsupportedPeriod(masked, names) ? hint : undefined;
  }
  if (
    !date.safeParse(today).success ||
    weekday.test(masked) ||
    malformedPrevious.test(masked)
  ) {
    return hint;
  }
  if (
    preceding &&
    yearless.test(match[0]) &&
    (preceding.start.slice(0, 4) !== preceding.end.slice(0, 4) ||
      (preceding.end.slice(5, 7) === "12" && january.test(match[0])))
  ) {
    return specifyYears;
  }
  const first = parseTerm(match[0], today, preceding?.start.slice(0, 4));
  if (typeof first === "string") {
    return first;
  }
  const left = masked.slice(0, match.index);
  let offset = match.index + match[0].length;
  const tail = masked.slice(offset);
  const join = separator.exec(tail);
  let { end } = first;
  if (join) {
    offset += join[0].length;
    const range = rangeEnd(
      masked.slice(offset),
      first,
      singleDay.test(match[0]),
      today
    );
    if (typeof range === "string") {
      return range;
    }
    offset += range.length;
    ({ end } = range);
  } else if (tail.startsWith("以来") && !wholeYear.test(match[0])) {
    end = today;
    offset += 2;
  } else if (before.test(left)) {
    return hint;
  }
  const right = masked.slice(offset);
  const other = `${left} ${right}`;
  if (
    after.test(right) ||
    term.test(other) ||
    unsupportedPeriod(other, names) ||
    comparison.test(other)
  ) {
    return hint;
  }
  const head = input.slice(0, match.index).replace(prefix, "").trim();
  const tailText = input.slice(offset).replace(suffix, "").trim();
  const gap = endsInCode.test(head) && startsInCode.test(tailText) ? " " : "";
  const text = head + gap + tailText;
  return { start: first.start, end, text };
}
