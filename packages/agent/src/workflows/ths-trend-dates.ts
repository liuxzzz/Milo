import { z } from "zod";
import type { Period } from "./review-period.js";
import { parseThsPeriod } from "./ths-period.js";

interface TrendDates {
  periods: Period[];
  text: string;
}

const maxPeriods = 12;
const day = 86_400_000;
const monthWidths = new Map([
  ["年", 12],
  ["季度", 3],
]);
const date = z.iso.date();
const hint =
  "请指定 3 至 12 个有效且互不重叠的日期或区间，例如「最近三个月」或「9月、10月和11月」。";
const future = "无法查询未来日期，请选截至今天的期间。";
const recent =
  /(?:最近|过去|近)\s*(?<count>[\d零〇一二两三四五六七八九十百千]+)\s*个?\s*(?<complete>完整的?)?\s*(?:自然)?(?<unit>交易日|天|日|星期|周|月份?|季度|年)/u;
const daily =
  /逐日|逐天|每日|每天|按日|按天|日度|日盈亏|日贡献|日收益|趋势|连续|持续/u;
const frequency = /(?:每|按|逐)个?(?:自然)?(?:季度?|周|星期|月|天|日|年)/gu;
const repeatedCount =
  /(?<count>[\d一二两三四五六七八九十]+)(?<unit>周|星期|个月|个?季度|天|年)(?=都|均|持续|连续|亏|赚|盈利|改善|拖累|下滑|恶化)/gu;
const join =
  /(?<join>对比(?:一下)?|比较(?:一下)?|相比(?:之下|较|于)?|相较于?|比起来?|比一比|(?<![a-z])vs\.?(?![a-z])|(?<![占配同环])比(?![亚特例率重值])|以及|和|与|跟|[、，,；;])/giu;
const conjunction = /^(?:和|以及|与|跟)$/u;
const leading = /^[\s，,、：:；;]*的?\s*/u;
const prefix = /(?:对比|比较|查看|在|于|从)\s*$/u;
const suffix = /^\s*(?:期间|之间|之内|内)?的?\s*/u;
const lists =
  /(?:[三四五六七八九十]+|\d+)个(?:不连续的?|不同的?)?(?:区间|时间段|日期)[：:]?/u;
const startsInCode = /^\w/u;
const endsInCode = /\w$/u;
const numerals = "零一二三四五六七八九";
const digits = /^\d+$/u;
const chinese = /^(?<tens>[一二三]?十)?(?<ones>[一二三四五六七八九])?$/u;
const yearNumber = /[零〇一二三四五六七八九]{4}(?=年)/gu;
const dateNumber = /[一二两三四五六七八九十]+(?=[月日号])/gu;
const bareMonth = /(?<![\w.年/#])(?:\d{1,2}月|第?[一二三四1-4]季度|Q[1-4])/iu;
const bareDay = /(?<![\w.月/#-])\d{1,2}[日号]/u;
const dated = /(?:今年|去年|\d{4}年|\d{4}Q[1-4])/iu;
const implicit = /同比|环比|同期/u;

function numberOf(raw: string) {
  if (digits.test(raw)) {
    return Number(raw);
  }
  const match = chinese.exec(raw.replace("两", "二"));
  if (!match?.groups) {
    return Number.NaN;
  }
  const { tens, ones } = match.groups;
  return (
    (tens ? numerals.indexOf(tens.slice(0, -1) || "一") * 10 : 0) +
    numerals.indexOf(ones ?? "零")
  );
}

const iso = (time: number) => new Date(time).toISOString().slice(0, 10);
function boundary(today: string, unit: string, back: number) {
  const anchor = new Date(today);
  if (unit === "天" || unit === "日") {
    return anchor.getTime() - back * day;
  }
  if (unit === "周" || unit === "星期") {
    return anchor.getTime() - (((anchor.getUTCDay() + 6) % 7) + back * 7) * day;
  }
  const width = monthWidths.get(unit) ?? 1;
  const month = (Math.floor(anchor.getUTCMonth() / width) - back) * width;
  return anchor.setUTCMonth(month, 1);
}

function combine(a: string, b: string) {
  return a + (endsInCode.test(a) && startsInCode.test(b) ? " " : "") + b;
}

// A curve spans consecutive periods, including the current period unless
// the question asks for completed periods only. Never join disjoint dates.
export function continuousDates(q: string, today: string) {
  const match = recent.exec(q);
  if (!match) {
    return parseThsPeriod(q, today);
  }
  const { count = "", complete, unit = "" } = match.groups ?? {};
  const n = numberOf(count);
  const text = q.replace(recent, " ").trim();
  if (
    unit === "交易日" ||
    !Number.isInteger(n) ||
    n < 1 ||
    n > 1200 ||
    !date.safeParse(today).success ||
    recent.test(text) ||
    parseThsPeriod(text, today)
  ) {
    return "请给出连续的自然日期范围，例如「最近三个月的收益曲线」。";
  }
  const start = iso(boundary(today, unit, n - (complete ? 0 : 1)));
  const end = complete ? iso(boundary(today, unit, 0) - day) : today;
  return { start, end, text };
}

function extraDate(
  text: string,
  today: string,
  n: number,
  unit: string,
  names?: readonly string[]
) {
  // Descriptions like 每季度 or 连续三个月都亏 qualify the filter. Keep
  // them in the result but don't parse the same duration a second time.
  const probe = text
    .replace(frequency, " ")
    .replace(repeatedCount, (raw: string, count: string, label: string) =>
      numberOf(count) === n && label.replace("个", "") === unit ? " " : raw
    );
  return (
    recent.test(text) ||
    implicit.test(text) ||
    Boolean(parseThsPeriod(probe, today, names))
  );
}

function relative(
  q: string,
  today: string,
  match: RegExpExecArray,
  names?: readonly string[]
) {
  const { count = "", complete, unit = "" } = match.groups ?? {};
  const n = numberOf(count);
  // An existing "近7天" request denotes one range unless daily analysis is explicit.
  if (
    n === 1 ||
    n === 2 ||
    ((unit === "天" || unit.endsWith("日")) &&
      !daily.test(q.replace(match[0], "")))
  ) {
    return;
  }
  if (
    !Number.isInteger(n) ||
    n < 3 ||
    n > maxPeriods ||
    !date.safeParse(today).success
  ) {
    return hint;
  }
  if (unit === "交易日") {
    return "请指定自然日或明确的日期列表，无法按交易日推算。";
  }
  const head = q.slice(0, match.index).replace(prefix, "").trim();
  const tail = q.slice(match.index + match[0].length).replace(suffix, "");
  const text = combine(head, tail).replace(leading, "").trim();
  if (extraDate(text, today, n, unit, names)) {
    return hint;
  }
  const periods = Array.from({ length: n }, (_, index) => {
    const back = n - index - (complete ? 0 : 1);
    const start = iso(boundary(today, unit, back));
    const end = back === 0 ? today : iso(boundary(today, unit, back - 1) - day);
    return { start, end };
  });
  return sorted(periods, text);
}

function normalized(
  raw: string,
  today: string,
  year?: string,
  previous?: Period
) {
  const text = raw
    .replaceAll("前年", `${Number(today.slice(0, 4)) - 2}年`)
    .replaceAll("前天", iso(Date.parse(today) - 2 * day))
    .replace(yearNumber, (value) =>
      Array.from(value, (c) => numerals.indexOf(c.replace("〇", "零"))).join("")
    )
    .replace(dateNumber, (value) => {
      const n = numberOf(value);
      return Number.isFinite(n) ? String(n) : value;
    });
  if (dated.test(text)) {
    return text;
  }
  if (previous && bareDay.test(text) && !bareMonth.test(text)) {
    return text.replace(bareDay, `${previous.start.slice(0, 7)}-$&`);
  }
  return year ? text.replace(bareMonth, `${year}年$&`) : text;
}

function sorted(periods: Period[], text: string) {
  periods.sort((a, b) => a.start.localeCompare(b.start));
  let end = "";
  let months = 0;
  const serial = (value: string) =>
    Number(value.slice(0, 4)) * 12 + Number(value.slice(5, 7));
  for (const { start, end: through } of periods) {
    if (
      !(date.safeParse(start).success && date.safeParse(through).success) ||
      start <= end ||
      start > through
    ) {
      return hint;
    }
    months += serial(through) - serial(start) + 1;
    if (months > 1200) {
      return "查询跨度过长，请缩短日期范围。";
    }
    end = through;
  }
  return { periods, text };
}

// Keep conjunctions inside names and filters, e.g. 和而泰 or 股票和基金.
function remaining(parts: string[], found: Map<number, Period>) {
  const first = Math.min(...found.keys());
  let text = "";
  for (const [i, word] of parts.entries()) {
    if (i % 2) {
      const connectsDates = i > first && found.has(i + 1);
      const marker =
        !conjunction.test(word) && (found.has(i - 1) || found.has(i + 1));
      if (connectsDates || marker) {
        continue;
      }
    }
    text = combine(text, word.trim());
  }
  return text.replace(lists, "").replace(leading, "").trim();
}

export function parseTrendDates(
  q: string,
  today: string,
  names?: readonly string[]
): TrendDates | string | undefined {
  const match = recent.exec(q);
  if (match) {
    return relative(q, today, match, names);
  }
  const parts = q.split(join);
  if (parts.length < 5) {
    return;
  }
  if (!date.safeParse(today).success) {
    return hint;
  }
  const found = new Map<number, Period>();
  let problem = "";
  let year: string | undefined;
  let previous: Period | undefined;
  let count = 0;
  for (let i = 0; i < parts.length; i += 2) {
    const raw = parts[i] ?? "";
    const value = normalized(raw, today, year, previous);
    const period = parseThsPeriod(value, today, names);
    if (!period) {
      continue;
    }
    count += 1;
    if (typeof period === "string") {
      problem = period.includes("未来") ? future : hint;
      continue;
    }
    if (dated.test(value)) {
      year = period.start.slice(0, 4);
    }
    previous = { start: period.start, end: period.end };
    found.set(i, previous);
    parts[i] = period.text;
  }
  if (count < 3) {
    return;
  }
  if (problem || count > maxPeriods || implicit.test(q)) {
    return problem || hint;
  }
  return sorted([...found.values()], remaining(parts, found));
}
