import type { ChatResponse, ReviewScope } from "@milo/contracts";
import { nextPage, readAccount } from "./review-query.js";
import { renderCashReport } from "./ths-cash-report.js";
import { type PeriodTurn, readPeriodContext } from "./ths-period-review.js";
import { previousPage } from "./ths-timeline.js";
import { continuousDates } from "./ths-trend-dates.js";

type Scope = Extract<ReviewScope, { kind: "ths" }>;
const selected = /所选月份?|选中月份?|当月|该月|月报/u;
const topic =
  /(?:资产|资金)(?:的|怎么|为什么)?(?:变动|变化|变了|变多|变少|增加|减少|增长|涨|跌|增减|多了|少了)|期[初末](?:总?资产|资金)|出入金|(?<!买)入金|(?<!卖)出金|转入|转出|净流入|净流出|分红|未解释差额|资金汇总/u;
const account = /(?:股票|基金)?(?:账户|账号)/u;
const all = /(?:全部|所有|各|每个|全)(?:账户|账号)/u;
const reference = /(?:这个|那个|该)(?:账户|账号)/u;
const stock = /股票(?:账户|账号)/u;
const fund = /基金(?:账户|账号)/u;
const detail = /按月|逐月|每个月|每月|分月|月份明细/u;
const whichMonth = /哪(?:一?个|些|几(?:个)?)?月(?:份)?/u;
const monthPeak =
  /哪(?:一?个)?月份?的?(?:投资)?(?:盈利|亏损|赚|亏|赔)(?:的?钱|得|的|了)?(?:最多|最高|最大)/gu;
const peakWords =
  /同花顺|投资账本|只看|查看|查询|看看|请问|帮我|一下|多少|[请问我想查看的呢吗啊是在和与及,。?!、:\s]/gu;
const peakHint =
  "请按账户指定至少两个月，从月初查到末月月报截止日，例如「去年账户1哪月赚得最多」。";
const summary = /返回|汇总|回到|切回|合计|总共|一共/u;
const follow =
  /实际赚|实际亏|差额|投资盈亏|投资收益|^(?:明细|净赚|净亏|赚|亏)(?:了|多少|钱|[呢。?!])*$/u;
const otherTopic =
  /归因|哪只|哪些|贡献|拖累|趋势|对比|比较|仓位|持仓|交易|流水|日历|回撤|曲线|清仓|习惯|买入|卖出|[单这那]笔|#|[LDTC]\d/iu;
const accountWords =
  /(?:这个|那个|该|每个|各|全部|所有|全|股票|基金)?(?:账户|账号)/gu;
const words =
  /同花顺|投资账本|期初|期末|总资产|资产|资金|出入金|出金|入金|转入|转出|流入|流出|分红|投资|盈亏|亏损|收益|损益|盈利|变动|变化|变了|变多|变少|增加|增长|减少|增减|差额|未解释|其他|其它|部分|产生|发生|从哪来|怎么来|多少|实际|到底|真正|净额|扣掉|扣除|减去|除去|剔除|排除|不算|不含|去掉|来自|其中|造成|导致|分别|之间|期间|区间|这段时间|那段时间|这段|那段|刚才|本次|因为|为什么|什么|怎么算|怎么|如何|有没有|是否|是不是|查下|核对|对账|分析|只看|查看|单看|看看|仅看|再看|改看|换成|切换到|改成|显示|列出|打开|查询|请问|帮我|看下|一下|返回|回到|切回|按月|每个月|每月|逐月|分月|月份明细|明细|详情|情况|汇总|合计|总共|一共|金额|[请问帮我想看查有没了呢吗啊吧的那还是多少钱元和及与后但却净赚挣亏涨跌多少,。?!、:\s]/gu;
const hint =
  "资产变动按账户核对。请指定一个连续区间和账户序号，或问「所选月资产变动」。";
const unavailablePeriod =
  "请指定一个连续区间核对资产变动，例如「10月到11月净转入多少」。";

function filter(input: string, explicit: number | undefined, prior?: Scope) {
  const reset = all.test(input);
  const same = reference.test(input);
  const equity = stock.test(input);
  const funds = fund.test(input);
  if (
    (equity && funds) ||
    (reset && (explicit || same || equity || funds)) ||
    (same && (!prior?.account || explicit))
  ) {
    return hint;
  }
  const asset = (equity && "stock") || (funds && "fund") || undefined;
  const keep = !(reset || explicit || (asset && !same));
  return {
    account: explicit ?? (keep ? prior?.account : undefined),
    asset: asset ?? (keep ? prior?.asset : undefined),
  } as const;
}

function needDates(prior?: Scope) {
  return (
    prior?.comparison ||
    prior?.trend ||
    prior?.curve ||
    prior?.calendar ||
    prior?.cycle
  );
}

function details(text: string, prior?: Scope) {
  if (detail.test(text) || (prior?.view === "cash" && text.includes("明细"))) {
    return true as const;
  }
  return summary.test(text) ? undefined : prior?.cashDetail;
}

// “哪月” asks for a result here. Remove only the complete question phrase
// before parsing dates, and never use a selected month as a comparison.
function peakQuery({ today, prior }: PeriodTurn, input: string) {
  const range = continuousDates(input, today);
  if (typeof range === "string") {
    return range;
  }
  const text = range?.text ?? input;
  const period = range ?? prior?.period;
  if (
    !period ||
    (!range && needDates(prior)) ||
    !period.start.endsWith("-01") ||
    period.start.slice(0, 7) === period.end.slice(0, 7)
  ) {
    return peakHint;
  }
  if ((prior?.symbol || prior?.instrument) && !account.test(text)) {
    return "按月盈亏比较只支持整个账户。请明确指定账户序号或全部账户。";
  }
  return { text, period, prior, offset: 0, cashDetail: undefined };
}

function query({ today, prior }: PeriodTurn, q: string) {
  const active = prior?.view === "cash";
  if (active && (nextPage.test(q) || previousPage.test(q))) {
    const offset = (prior.offset ?? 0) + (nextPage.test(q) ? 1 : -1);
    return {
      offset,
      prior,
      text: "",
      period: prior.period,
      cashDetail: prior.cashDetail,
    };
  }
  const explicit = topic.test(q);
  if (!explicit && (!active || otherTopic.test(q))) {
    return;
  }
  return rangeQuery(q, today, prior, explicit);
}

function rangeQuery(
  q: string,
  today: string,
  prior: Scope | undefined,
  explicit: boolean
) {
  const reset = selected.test(q);
  const input = q.includes("差额")
    ? q.replace(selected, "").replace(whichMonth, "按月")
    : q.replace(selected, "");
  const period = continuousDates(input, today);
  if (typeof period === "string") {
    return explicit ? period : undefined;
  }
  const text = period?.text ?? input;
  if (
    !(
      explicit ||
      reset ||
      period ||
      account.test(text) ||
      detail.test(text) ||
      follow.test(text)
    )
  ) {
    return;
  }
  if (reset ? period : !period && needDates(prior)) {
    return unavailablePeriod;
  }
  const crossPeriod =
    period &&
    account.test(text) &&
    (prior?.comparison || prior?.trend || prior?.curve || prior?.calendar);
  const previous =
    reset || !(prior?.period || prior?.view === "cash" || crossPeriod)
      ? undefined
      : prior;
  return {
    prior: previous,
    text,
    period: period ?? previous?.period,
    offset: 0,
    cashDetail: details(text, previous),
  };
}

export async function reviewThsCash(
  turn: PeriodTurn,
  question: string
): Promise<ChatResponse | undefined> {
  const { data, today } = turn;
  const q = question
    .normalize("NFKC")
    .trim()
    .replaceAll(/\s+/gu, " ")
    .replaceAll(/(?<!\d) | (?!\d)/gu, "");
  const input = q.replace(monthPeak, " ");
  const comparing = input !== q;
  const request = comparing ? peakQuery(turn, input) : query(turn, q);
  if (!request) {
    return;
  }
  if (typeof request === "string") {
    return { text: request, review: turn.prior };
  }
  const { prior, text, offset, cashDetail } = request;
  const range = request.period ?? {
    start: `${data.month}-01`,
    end: data.through,
  };
  if (range.end > today) {
    return { text: "请选择截至今天的日期范围。" };
  }
  // Keep only the account selector for directory mapping. Cash questions
  // change the metric without dropping a previously selected account.
  const context = await readPeriodContext(
    { ...turn, prior },
    range,
    text.replace(words, "")
  );
  if ("text" in context) {
    return context;
  }
  const { current, period, inherited } = context;
  if (comparing && period.end !== context.months.at(-1)?.through) {
    return { text: peakHint, review: prior };
  }
  const parsed = readAccount(text, current.lookup, "该区间");
  if (typeof parsed === "string") {
    return { text: parsed, review: prior };
  }
  // A new dated question about a security still belongs to attribution.
  const rest = parsed.input.replace(accountWords, "");
  if (comparing && rest.replace(peakWords, "")) {
    return { text: peakHint, review: prior };
  }
  if (!comparing && rest.replace(words, "")) {
    return topic.test(q) || q.includes("差额")
      ? { text: hint, review: prior }
      : undefined;
  }
  const selectedAccount = filter(parsed.input, parsed.explicit, inherited);
  if (typeof selectedAccount === "string") {
    return { text: selectedAccount, review: prior };
  }
  const { account: number, asset } = selectedAccount;
  if (number && asset && current.lookup.accounts[number - 1]?.kind !== asset) {
    return { text: "账户序号与账户类型不符，请核对后重试。", review: prior };
  }
  const scope: Scope = {
    kind: "ths",
    view: "cash",
    month: data.month,
    revision: data.revision,
    period,
    account: number,
    asset,
    cashDetail,
    offset,
  };
  return renderCashReport(context, scope);
}
