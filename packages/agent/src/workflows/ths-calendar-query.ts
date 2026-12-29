import { z } from "zod";
import { nextPage } from "./review-query.js";
import { endDay } from "./ths-cycle-evidence.js";
import { parseThsPeriod } from "./ths-period.js";
import type { Scope } from "./ths-window-query.js";

type Focus = NonNullable<Scope["calendar"]>["focus"];
export interface CalendarRequest {
  day?: string | undefined;
  focus?: Focus;
  inherit: boolean;
  month: string;
  offset: number;
  resume: boolean;
  text: string;
}
const inherited = /只看|该账户|这个账户/u;
const calendar = /日历|(?:每日|每天|逐日|按日)(?:的)?(?:盈亏|收益|损益)/u;
const monthToken =
  /(?:\d{4}年|今年|去年)?\d{1,2}月|\d{4}[-/]\d{1,2}(?![-/\d])|上[上一]?个?月|本月|这个?月/u;
const chosen = /所选月份?|选中月份?|月报|当月|该月/u;
const dailyTrend =
  /(?:最近|过去|近)\s*[一二两三四五六七八九十\d]+\s*(?:个)?(?:完整)?(?:自然)?(?:天|日|周|月|季|年)/u;
const back =
  /(?:回到|切回|返回|重看|再看)(?:原来|之前|刚才)?的?(?:盈亏|收益)?日历/u;
const prev = /^(?:请|看|返回)?(?:上一页|上页)[呢吧。？！!?]*$/u;
const filter =
  /^(?:只看|再看|切换到|看|单看|换成|查看)?(?:全部|所有|各|这个|第?[零一二两三四五六七八九十\d]+个?)?(?:股票|基金)?(?:账户|账号)\s*[零一二两三四五六七八九十\d]*[呢吗吧。？！!?\s]*$/u;
const simpleMonth =
  /^(?:那|换成|改成|看|再看|看看)?(?:上[上一]?个?月|本月|这个?月|(?:\d{4}年)?\d{1,2}月|\d{4}[-/]\d{1,2})[呢吧。？！!?\s]*$/u;
const date = z.iso.date();
const shortDay = /(?<![\w月年/-])(?<number>\d{1,2})\s*[日号]/u;
const dateSpaces = /(?<=\d)\s+(?=[年月日号])|(?<=[年月])\s+(?=\d)/gu;
const dayMention = /\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d月\d|今天|昨天|今日|昨日/u;
const relativeDay = /那一天|这一天|当日|当天|这天|那天|该日/u;
const extremeDay =
  /哪一?天|哪一?日|几号|哪号|一天|一日|那天|当天|最佳盈利日|最大亏损日|最[赚亏]的?日子/u;
const best =
  /(?:赚(?:钱)?|盈利|收益)(?:了|得|的)?最[好多高大]|最赚|最佳盈利日/u;
const worst =
  /(?:亏(?:损|钱)?|赔(?:钱)?)(?:了|得|的)?最[多大惨]|最亏|最大亏损日/u;
const dayDetail = /流水|交易|买卖|成交|归因|贡献|拖累|哪些股票|哪只股票/u;
const dayAmount = /盈亏|收益|损益/u;

export const calendarHint =
  "请指定一个月份和账户，例如「11月账户1的盈亏日历」。";
export const dayHint =
  "请从本页选择一个账户和有记录的日期，例如「账户1 3号的收益归因」。";
export const inspectDay = (text: string) =>
  dayDetail.test(text) || (relativeDay.test(text) && dayAmount.test(text));
export const onThisDay = (text: string) => relativeDay.test(text);
export const removeDay = (text: string) => text.replace(relativeDay, "");

// “11月3日当天” names one date. A range or invalid date must never
// fall back to the previous turn's day.
export function explicitDay(text: string, today: string) {
  const parsed = parseThsPeriod(text, today);
  if (!parsed) {
    return;
  }
  return (
    typeof parsed !== "string" &&
    parsed.start === parsed.end &&
    dayMention.test(text.replace(dateSpaces, ""))
  );
}

function activeFocus(q: string): Focus {
  if (!extremeDay.test(q) || (best.test(q) && worst.test(q))) {
    return;
  }
  return focusOf(q);
}

function focusOf(q: string): Focus {
  if (worst.test(q)) {
    return "worst";
  }
  if (best.test(q)) {
    return "best";
  }
}

function numberedDay(
  q: string,
  prior: Scope,
  today: string
): CalendarRequest | string | undefined {
  const { calendar: selected, period } = prior;
  const n = shortDay.exec(q)?.groups?.number;
  const dateOnly = period && period.start === period.end && !prior.symbol;
  if (!n || dayMention.test(q) || !(selected || dateOnly)) {
    return;
  }
  const month = selected?.month ?? period?.start.slice(0, 7);
  const day = `${month}-${n.padStart(2, "0")}`;
  if (!(month && date.safeParse(day).success) || day > today) {
    return dayHint;
  }
  return {
    month,
    day,
    text: q.replace(shortDay, " "),
    offset: 0,
    inherit: true,
    resume: Boolean(selected),
  };
}

function fromCalendar(
  q: string,
  prior: Scope,
  today: string
): CalendarRequest | string | undefined {
  const selected = prior.calendar;
  const numbered = numberedDay(q, prior, today);
  if (numbered || !selected) {
    return numbered;
  }
  const base = {
    month: selected.month,
    offset: prior.offset ?? 0,
    inherit: true,
    resume: true,
  };
  if (nextPage.test(q) || prev.test(q)) {
    return {
      ...base,
      offset: base.offset + (prev.test(q) ? -1 : 1),
      text: "",
      focus: selected.focus,
    };
  }
  if (filter.test(q)) {
    return { ...base, offset: 0, text: q, focus: selected.focus };
  }
  if (dayMention.test(q)) {
    const parsed = parseThsPeriod(q, today);
    if (
      parsed &&
      typeof parsed !== "string" &&
      parsed.start === parsed.end &&
      parsed.start.startsWith(selected.month)
    ) {
      return { ...base, day: parsed.start, text: parsed.text };
    }
    return;
  }
  if (onThisDay(q) && !focusOf(q)) {
    if (selected.selectedDate) {
      return { ...base, day: selected.selectedDate, text: removeDay(q) };
    }
    if (!selected.focus) {
      return dayHint;
    }
    return { ...base, focus: selected.focus, text: removeDay(q) };
  }
}

function parseMonth(input: string, today: string, fixed: boolean) {
  // Parse just the month. Phrases such as 哪天亏得最多 are selectors,
  // not additional dates. Any unconsumed dates fail the intent check.
  const token = monthToken.exec(input);
  if (!token) {
    return;
  }
  const parsed = parseThsPeriod(token[0], today);
  if (typeof parsed === "string") {
    return parsed;
  }
  if (
    !parsed ||
    fixed ||
    !parsed.start.endsWith("-01") ||
    dayMention.test(input)
  ) {
    return calendarHint;
  }
  const end = endDay(parsed.start.slice(0, 7));
  return parsed.end === (end > today ? today : end)
    ? { ...parsed, text: input.replace(monthToken, " ") }
    : calendarHint;
}

export function calendarRequest(
  q: string,
  prior: Scope | undefined,
  today: string,
  month: string
): CalendarRequest | string | undefined {
  const asksDay = extremeDay.test(q) && Boolean(focusOf(q));
  const returning = back.test(q);
  const last = prior?.calendar;
  if (!(calendar.test(q) || asksDay || (last && simpleMonth.test(q)))) {
    return prior && fromCalendar(q.replace(dateSpaces, ""), prior, today);
  }
  if (!q.includes("日历") && dailyTrend.test(q)) {
    return;
  }
  const fixed = chosen.test(q);
  const key = fixed
    ? month
    : (last?.month ??
      (returning ? prior?.period?.start.slice(0, 7) : undefined) ??
      month);
  const input = q.replace(dateSpaces, "").replace(chosen, " ");
  const parsed = parseMonth(input, today, fixed);
  if (typeof parsed === "string") {
    return parsed;
  }
  const target = parsed?.start.slice(0, 7) ?? key;
  const resume = Boolean(last && target === last.month && !fixed);
  const inherit =
    returning ||
    Boolean(
      last && !fixed && (asksDay || simpleMonth.test(q) || inherited.test(q))
    );
  return {
    month: target,
    inherit,
    resume,
    offset: 0,
    text: parsed?.text ?? input,
    focus: activeFocus(q),
  };
}

const intentWords =
  /盈亏日历|收益日历|损益日历|日历|每日|每天|逐日|按日|日盈亏|盈亏|损益|收入|收益|最佳盈利日|最大亏损日|盈利|亏损|赚钱|赔钱|亏钱|最多|最大|最高|最低|最好|最惨|最赚|最亏|哪天|哪一天|哪一日|哪日|几号|哪号|日子|一天|一日|当日|当天|那天|那一天|天数|赚|赔|亏|账户|账号|股票|基金|全部|所有|每个|这个|各个|再看|回到|返回|重看|切回|换成|改成|切换到|只看|单看|查看|看看|查询|显示|帮我|请问|明细|统计|情况|多少|一共|几天|一下|之前|原来|刚才|[得的了呢吗吧这那想我请查各看有是在哪和与及又但，。？！!?,、：:\s]/gu;
export function plainCalendar(text: string) {
  return !text.replace(intentWords, "").trim();
}
