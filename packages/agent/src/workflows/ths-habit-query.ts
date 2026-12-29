import type {
  ReviewHabits,
  ReviewScope,
  StoredThsMonth,
} from "@milo/contracts";
import {
  isTradeHabitRequest,
  isTradeStyleRequest,
  isTradeTimingRequest,
} from "@milo/domain";
import type { Period } from "./review-period.js";
import { nextPage, readAccount } from "./review-query.js";
import { previousPage } from "./ths-timeline.js";
import { continuousDates } from "./ths-trend-dates.js";

export type HabitScope = Extract<ReviewScope, { kind: "habits" }>;
type Action = "back" | "next" | "previous" | "group" | "entry" | "report";
export interface HabitQuery {
  account: number | undefined;
  action: Action;
  number?: number | undefined;
  period: Period;
  prior?: HabitScope | undefined;
  view: ReviewHabits["view"];
}
const reset =
  /^(?:查看|分析|刷新|重查|重新查看|重新分析)?(?:我的)?(?:操作|交易)习惯[。?!]*$/u;
const refreshTiming =
  /^(?:刷新|重查|重新查看|重新核对|重新分析)(?:当月|所选月份?)全部账户追涨杀跌[。?!]*$/u;
const back =
  /^(?:返回|回到|切回)(?:原来的?)?(?:操作习惯|交易习惯|习惯列表|分组)[吧。?!]*$/u;
const ref =
  /^(?:查看|打开|看看|核对|只看|请看)?(?<kind>G|E)(?<number>[1-9]\d{0,9})(?:这笔|那笔|该笔)?(?:的)?(?:交易|流水|证据|记录|明细|详情|费用|手续费|备注|数量|金额|价格|单价|和|呢|是多少|多少|什么|[。?!,、])*$/iu;
const detail =
  /^(?:那笔|这笔|该笔|刚才那笔)?(?:的)?(?:备注|费用|手续费|数量|金额|价格|单价)(?:呢|是多少|多少|什么|[。?!])*$/u;
const hasRef = /(?<!\w)[GE]\d/iu;
const all = /全部账户|所有账户|全部账号|所有账号|各账户|每个账户|全账户/u;
const questionDay = /哪一?[天日]/gu;
const styleWords =
  /根据|基于|使用|结合|拿出|实际|历史|过往|个人|风格|记录|流水|特征|特点|看出|判断|质量|决策|评价|评估|表现|到底是?|属于|哪种|是什么|梳理|帮忙|进行|真实|具体|全部|数据|行为|全面|详细|深入|深度|以来|里的?|拿|用|来|吧|一下|分析下/gu;
const yearBack = /(?:过去|最近|近)(?:一|1)年/u;
const englishStyle =
  /^(?:please )?(?:(?:review|analy[sz]e|assess|summari[sz]e) )?(?:my )?(?:investment|trading|investing) style(?: (?:over |for |in )?(?:the )?(?<year>past year|last year|past 12 months|last 12 months))?[.?!]?$/iu;

function rollingYear(text: string, today: string) {
  if (!yearBack.test(text)) {
    return text;
  }
  const end = new Date(today);
  if (!Number.isFinite(end.getTime())) {
    return text;
  }
  const prior = new Date(end);
  prior.setUTCFullYear(end.getUTCFullYear() - 1);
  if (prior.getUTCMonth() !== end.getUTCMonth()) {
    prior.setUTCDate(0);
  }
  const days = (end.getTime() - prior.getTime()) / 86_400_000;
  return text.replace(yearBack, `最近${days}天`);
}

const timingWords =
  /(?:追涨|追高)(?:买入)?|杀跌(?:卖出)?|(?:上涨|涨)(?:了|后|完|就|再|时|的时候|了才|后才|了就|完就|后再){1,3}买入?|(?:下跌|跌)(?:了|后|完|就|再|时|的时候|了才|后才|了就|完就|后再){1,3}卖出?|交易时机|买卖时机|实际|历史|记录|真实|流水|数据|基于|根据|结合|重新|拿|来|用|分析下|现象|行为|全面|深入|倾向|股票/gu;
const englishTiming =
  /^(?:please )?(?:(?:do|did) i (?:often )?|(?:analy[sz]e|review) (?:my )?)?(?:trading timing|chas(?:e|ed|ing) (?:rall(?:y|ies)|gains?|rising prices)(?: (?:and|or) panic[ -]?sell(?:ing)?)?|panic[ -]?sell(?:ing)?)(?: (?:over |for |in )?(?:the )?(?<year>past year|last year|past 12 months|last 12 months))?[.?!]?$/iu;
const timingHint =
  "一次可核对一个连续区间内全部账户或一个账户的股票买卖。按前一交易日涨跌至少 3% 筛选，例如「最近三个月账户1追涨杀跌」。";
const selected = /所选月份?|选中月份?|当月|该月|月报/u;
const sameDay = /同日|当天|同一天|日内|当日|同一交易日|双向|又买又卖|既买又卖/u;
const repeated = /反复|重复|来回|多次/u;
const deviation = /原则|偏差|偏离|违规|违反|违背/u;
const generic = /最多|习惯|频率|频次|频繁|太多|过多|过度/u;
const unsupported =
  /先买|先卖|先后|做T|换手|盈利|亏|收益|胜率|原因|为什么|成本|买入|卖出|对比|比较|超过|上限|持仓|仓位|仅买|只买|只卖|没有交易/u;
const allowed =
  /投资原则|原则|习惯|偏差|偏离|背离|违反|违背|违规|符合|遵守|遵循|执行|按照|核对|检查|一致|对照|频率|频次|频繁|过度|反复|重复|来回|多次|操作|交易|买卖|进出|双向|又买又卖|既买又卖|双边|同日|当日|当天|日内|同一天|同一交易日|同一证券|哪些证券|哪些标的|哪些股票|哪只股票|哪些|哪天|几次|几笔|发生|出现|次数|全账户|这个账户|该账户|最近|这段时间|期间|上面|刚才|投资|主要|情况|是否|是不是|有没有|什么|太多|过多|经常|多少|怎么样|如何|怎么|每次|一直|有无|只看|仅看|帮我|一下|分析|查看|查询|看看|再看|回顾|复盘|列出|总结|改看|换成|改成|切换到|显示|看到|告诉|目前|存在|笔数|出现过|过于|哪些地方|哪一天|哪几天|最多|最频繁|常常|反复出现|[我的你请想问有是没了太多很吗呢吧啊呀那又做过看查在从按与和对给些天,。?!、:]/gu;
const timeFollow =
  /^(?:那|再看|看看|换成|改成|只看|查看|看)?(?:最近|过去|近|[今昨去上本这]|\d{1,4}[月年/-])/u;
const accountFollow =
  /^(?:那|再看|看看|切换到|换成|改成|只看|查看|看)?(?:第?[\d一二两三四五六七八九十]+个?|全部|所有|各|每个)?(?:账户|账号)/u;
const followOnly =
  /^(?:那|再看|看看|换成|改成|切换到|只看|查看|看|呢|吧|的|[。?!,])*$/u;
const hint =
  "请一次查一个连续区间的操作习惯。例如「最近三个月的交易频率」「账户1反复交易」「原则偏差」。";
const specificRule =
  /不(?:得|要|能)?(?:超过|高于|多于|超)|上限|(?:最多|至多|限制在|≤|<=)[零一二两三四五六七八九十百\d]+[笔次]|同一证券同日不双向交易/u;
const first = "请先问「操作习惯」，再选本页的 G 编号查看流水、E 编号查看单笔。";

function navigate(
  q: string,
  prior?: HabitScope
): HabitQuery | string | undefined {
  if (!prior) {
    return hasRef.test(q) || back.test(q) ? first : undefined;
  }
  const match = ref.exec(q)?.groups;
  let action: Action | undefined;
  let number: number | undefined;
  if (match) {
    action = match.kind?.toUpperCase() === "G" ? "group" : "entry";
    number = Number(match.number);
  } else if (hasRef.test(q)) {
    return first;
  } else if (back.test(q)) {
    action = "back";
  } else if (nextPage.test(q)) {
    action = "next";
  } else if (previousPage.test(q)) {
    action = "previous";
  } else if (detail.test(q)) {
    action = "entry";
    number = prior.evidence?.selected;
  }
  if (!action) {
    return;
  }
  return {
    action,
    number,
    prior,
    view: prior.view,
    period: prior.period,
    account: prior.account,
  };
}

function pickView(q: string, prior?: HabitScope): ReviewHabits["view"] {
  if (deviation.test(q)) {
    return "deviations";
  }
  if (sameDay.test(q)) {
    return "both";
  }
  if (repeated.test(q)) {
    return "repeated";
  }
  return generic.test(q) ? "days" : (prior?.view ?? "days");
}

export function habitQuery(
  question: string,
  data: StoredThsMonth,
  today: string,
  prior?: HabitScope
): HabitQuery | string | undefined {
  const translated = englishStyle.exec(question.trim());
  const timing = englishTiming.exec(question.trim());
  let local = question;
  if (timing) {
    local = timing.groups?.year ? "过去一年追涨杀跌" : "追涨杀跌";
  }
  if (translated && isTradeHabitRequest(question)) {
    local = translated.groups?.year ? "过去一年交易风格" : "交易风格";
  }
  const text = local
    .normalize("NFKC")
    .trim()
    .replaceAll(/\s+/gu, " ")
    .replaceAll(/(?<!\d) | (?!\d)/gu, "");
  const nav = navigate(text, prior);
  if (nav) {
    return nav;
  }
  const fresh = reset.test(text) || refreshTiming.test(text);
  const topic = fresh || isTradeHabitRequest(question);
  if (topic && specificRule.test(text)) {
    return "只按「个人记忆」中已确认的原则核对。请先将规则单独保存为一条原则，例如「每日交易不超过3笔」。已保存的话，直接问「原则偏差」。";
  }
  if (
    !(topic || (prior && (accountFollow.test(text) || timeFollow.test(text))))
  ) {
    return;
  }
  const previous = fresh ? undefined : prior;
  return reportQuery(
    refreshTiming.test(text) ? "追涨杀跌" : text,
    data,
    today,
    previous,
    topic
  );
}
const accountReference = /这个账户|该账户/u;
function reportQuery(
  text: string,
  data: StoredThsMonth,
  today: string,
  previous: HabitScope | undefined,
  topic: boolean
): HabitQuery | string | undefined {
  const account = readAccount(text, data, "所选月");
  if (typeof account === "string") {
    return topic ? account : undefined;
  }
  const { explicit, input } = account;
  const allAccounts = all.test(input);
  const thisMonth = selected.test(input);
  const { query, period, style, timing } = parseRange(input, today, previous);
  if (typeof period === "string") {
    return topic ? period : undefined;
  }
  const rest = (period?.text ?? query).replaceAll(" ", "");
  if (!(topic || followsReport(rest, period, explicit, allAccounts))) {
    return;
  }
  const conflict = Boolean((explicit && allAccounts) || (thisMonth && period));
  const view = chooseView(rest, { timing, style, conflict }, previous);
  if (!view) {
    return timing ? timingHint : hint;
  }
  if (
    accountReference.test(rest) &&
    (allAccounts || explicit || !previous?.account)
  ) {
    return "请只指定一个账户序号，或单独查询全部账户。";
  }
  return reportScope(
    data,
    previous,
    allAccounts ? undefined : (explicit ?? previous?.account),
    view,
    period,
    thisMonth
  );
}
function followsReport(
  text: string,
  period: Period | undefined,
  explicit: number | undefined,
  allAccounts: boolean
) {
  return (period || explicit || allAccounts) && followOnly.test(text);
}
function chooseView(
  rest: string,
  {
    timing,
    style,
    conflict,
  }: { timing: boolean; style: boolean; conflict: boolean },
  previous?: HabitScope
) {
  if (conflict) {
    return;
  }
  if (timing) {
    return style || hasUnsupportedTiming(rest) ? undefined : "timing";
  }
  if (unsupported.test(rest) || hasUnsupportedTerms(rest, style)) {
    return;
  }
  return style ? "style" : pickView(rest, previous);
}
function reportScope(
  data: StoredThsMonth,
  previous: HabitScope | undefined,
  account: number | undefined,
  view: ReviewHabits["view"],
  period: Period | undefined,
  thisMonth: boolean
): HabitQuery {
  const original = { start: `${data.month}-01`, end: data.through };
  return {
    account,
    action: "report",
    view,
    period: period ?? (thisMonth ? original : (previous?.period ?? original)),
    prior: previous,
  };
}

function parseRange(input: string, today: string, previous?: HabitScope) {
  const query = input
    .replace(questionDay, "")
    .replace(all, "")
    .replace(selected, "")
    .replaceAll(" ", "");
  const style = isTradeStyleRequest(query);
  const timing = isTradeTimingRequest(query);
  const period = continuousDates(
    timing || previous?.view === "timing" || style || previous?.view === "style"
      ? rollingYear(query, today)
      : query,
    today
  );
  return { query, period, style, timing };
}
function hasUnsupportedTiming(rest: string) {
  const normalized = rest.replace(timingWords, "");
  return (
    unsupported.test(normalized) ||
    deviation.test(normalized) ||
    sameDay.test(normalized) ||
    repeated.test(normalized) ||
    Boolean(normalized.replace(allowed, ""))
  );
}

function hasUnsupportedTerms(rest: string, style: boolean) {
  const normalized = style ? rest.replace(styleWords, "") : rest;
  return Boolean(normalized.replace(allowed, ""));
}
