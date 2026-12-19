import { z } from "zod";

const fullDate =
  /(?<!\d)(?<year>\d{4})[-年/](?<month>\d{1,2})[-月/](?<day>\d{1,2})[日号]?(?!\d)/gu;
const month =
  /(?:(?<year>\d{4})年)?(?<month>\d{1,2})月|(?<isoYear>\d{4})-(?<isoMonth>\d{2})/u;
const quarter =
  /(?:(?<year>\d{4})年?)?(?:第?(?<quarter>[一二三四1-4])季度|Q(?<quarterNumber>[1-4]))/iu;
const year = /(?<year>\d{4})年|今年|去年/u;
const week = /上周|本周|这周|上个星期|这个星期/u;
const multiple =
  /(?:月|年|季度?|周|\d{4}-\d{2}|Q[1-4]).{0,2}(?:到|至|和|比|~|～|—).{0,8}(?:月|季|年|周|\d{4}-\d{2}|Q[1-4])/iu;
const partialPeriod =
  /上旬|中旬|下旬|月初|月末|月底|年初|年末|年底|上半年|下半年|前[一二三四1-4]季度/u;
const shortEnd =
  /^\s*(?:到|至|~|～|—|-)\s*(?:(?<month>\d{1,2})[月/-])?(?<day>\d{1,2})(?:日|号)?(?!\d|月|年|[-/])/u;
const toToday = /^\s*(?:到|至)(?:今天|今日|现在|今)/u;
const unfinishedRange = /^\s*(?:到|至|~|～|—|-|以来|之后|之前|开始|和|与)/u;
const ambiguousPrefix = /(?:至|截止|截至|从|到)\s*$/u;
const yearToDate = /今年以来|年初至今|今年至今/u;
const incompleteDate =
  /(?:\d{4}[-/]\d{1,2}[-/]\d|\d{1,2}月\d{1,2}[日号]|(?:今年|去年)\d{1,2}[-/]\d{1,2})/u;
const relativeMonth = /上个?月|本月|这个?月/u;
const relativeQuarter = /上个?季度|本季|这个?季度/u;
const recent = /(?:过去|最近|近)\s*(?<days>\d{1,4})\s*天/u;
const unknownTime = /[年月日周季天]|\d{4}[-/]\d/u;
const calendar = z.iso.date();
const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) =>
  new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
const dateHint =
  "请给出一个明确期间，例如「2026年10月」或「2026-10-01 到 2026-10-31」。";
export interface Period {
  end: string;
  start: string;
}

function span(y: number, m: number, months: number) {
  return { start: iso(y, m, 1), end: iso(y, m + months, 0) };
}

function dateValue(match: RegExpMatchArray) {
  return `${match[1]}-${pad(Number(match[2]))}-${pad(Number(match[3]))}`;
}

function endDate(text: string, first: RegExpMatchArray, today: string) {
  const index = first.index ?? 0;
  const tail = text.slice(index + first[0].length);
  if (toToday.test(tail)) {
    return today;
  }
  const partial = shortEnd.exec(tail);
  if (partial) {
    const m = partial.groups?.month ?? first[2];
    return `${first[1]}-${pad(Number(m))}-${pad(Number(partial.groups?.day))}`;
  }
  return unfinishedRange.test(tail) ||
    ambiguousPrefix.test(text.slice(0, index))
    ? null
    : dateValue(first);
}

const dateSpaces = /(?<=\d)\s+(?=[年月日号])|(?<=[年月])\s+(?=\d)/gu;

export function reviewPeriod(
  input: string,
  today: string
): Period | string | undefined {
  const text = input.replace(dateSpaces, "");
  const [first, last, extra] = text.matchAll(fullDate);
  if (first) {
    const start = dateValue(first);
    const end = last ? dateValue(last) : endDate(text, first, today);
    if (
      extra ||
      !end ||
      !calendar.safeParse(start).success ||
      !calendar.safeParse(end).success ||
      start > end
    ) {
      return dateHint;
    }
    return { start, end };
  }
  if (yearToDate.test(text)) {
    return { start: `${today.slice(0, 4)}-01-01`, end: today };
  }
  if (
    incompleteDate.test(text) ||
    multiple.test(text) ||
    partialPeriod.test(text)
  ) {
    return dateHint;
  }
  return namedPeriod(text, today);
}

function namedPeriod(text: string, today: string) {
  const d = new Date(today);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  if (text.includes("今天") || text.includes("昨天")) {
    const date = iso(y, m, d.getUTCDate() - (text.includes("昨天") ? 1 : 0));
    return { start: date, end: date };
  }
  const days = recent.exec(text)?.[1];
  if (days) {
    return Number(days) > 0
      ? { start: iso(y, m, d.getUTCDate() - Number(days) + 1), end: today }
      : dateHint;
  }
  const matchedWeek = week.exec(text);
  if (matchedWeek) {
    const offset =
      ((d.getUTCDay() + 6) % 7) + (matchedWeek[0].startsWith("上") ? 7 : 0);
    const start = d.getUTCDate() - offset;
    return { start: iso(y, m, start), end: iso(y, m, start + 6) };
  }
  const monthTerm = relativeMonth.exec(text);
  if (monthTerm) {
    return span(y, monthTerm[0].startsWith("上") ? m - 1 : m, 1);
  }
  const quarterTerm = relativeQuarter.exec(text);
  if (quarterTerm) {
    return span(
      y,
      Math.floor((m - 1) / 3) * 3 +
        1 -
        (quarterTerm[0].startsWith("上") ? 3 : 0),
      3
    );
  }
  return absolutePeriod(text, y - (text.includes("去年") ? 1 : 0));
}

function absolutePeriod(text: string, y: number) {
  const q = quarter.exec(text);
  if (q) {
    const value = q[2] ?? q[3] ?? "";
    const n = Number(value) || "一二三四".indexOf(value) + 1;
    return span(Number(q[1] ?? y), n * 3 - 2, 3);
  }
  const match = month.exec(text);
  if (match) {
    const n = Number(match[2] ?? match[4]);
    return n >= 1 && n <= 12
      ? span(Number(match[1] ?? match[3] ?? y), n, 1)
      : dateHint;
  }
  const yearMatch = year.exec(text);
  if (yearMatch) {
    return span(Number(yearMatch[1] ?? y), 1, 12);
  }
  const stripped = text
    .replaceAll("日历", "")
    .replaceAll("哪天", "")
    .replaceAll("每日", "")
    .replaceAll("按日", "")
    .replaceAll("每天", "")
    .replaceAll("当日", "")
    .replaceAll("交易日", "");
  return unknownTime.test(stripped) ? dateHint : undefined;
}
