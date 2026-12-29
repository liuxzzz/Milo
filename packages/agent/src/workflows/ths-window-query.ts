import type { ReviewScope } from "@milo/contracts";
import { nextPage } from "./review-query.js";
import { parseComparisonDates } from "./ths-comparison-dates.js";
import { comparisonTag, wantsOne } from "./ths-comparison-selection.js";
import { requestedCycle } from "./ths-cycle-choice.js";
import { parseThsPeriod } from "./ths-period.js";
import { backToTimeline, previousPage } from "./ths-timeline.js";

export type Scope = Extract<ReviewScope, { kind: "ths" }>;
export type Page = NonNullable<Scope["windowRows"]>;
export type WindowScope = Scope & { windowRows: Page };
export const monthlyRequest = /所选月|选中月|当月|该月|月报/u;
export const positionTag = /(?<!\w)P[1-9]\d{0,6}(?!\w)/iu;
export const rowTag = /(?<!\w)(?<type>[LD])(?<index>[1-9]\d{0,8})(?!\w)/iu;
export const stepTag = /(?<!\w)T[1-9]\d{0,8}(?!\w)/iu;
export const cycleTopic =
  /完整复盘|持有期|复算|盈亏|盈利|赚|亏|收益|利润|净额|成本|余量|还剩|剩余|清仓复盘/u;
const tradeTopic =
  /流水|交易明细|交易记录|交易列表|成交|交割单|买卖记录|买卖明细|逐笔|每笔|清仓记录|清仓明细|清仓列表|清仓复盘|哪些.*清仓/u;
const detail =
  /这笔|那笔|这一笔|刚才那笔|手续费|费用|备注|单价|成交价|第.{1,5}[笔条]/u;
const operation = /买入|卖出|申购|赎回|买卖/gu;
const closeTopic = /清仓/u;
const returnTo =
  /^(?:请|帮我)?(?:返回|回到|再看|切回|重新看)(?:原来的?|之前的?|刚才的?|原|上次的?)?(?:两期|区间|同期)?(?:盈亏|贡献|收益归因|比较|对比|盈亏比较|盈亏对比|对比图|比较图|贡献图|图表|仓位|仓位变化)[呢吧。？?!！\s]*$/u;
const listBack =
  /^(?:回到|返回|重看|再看|查看)?(?:刚才的?|原来的?|本页|原|上次的?)?(?:交易流水|流水|交易|清仓)?列表[呢吧。？?!！\s]*$/u;
const paired = /两期|两段|前期|后期|两个区间/u;
const recent = /(?:最近|最新|最后|最早)(?:的)?(?:一|1)[笔条]/u;
const ordinal =
  /(?:本页|列表)\s*的?\s*第\s*(?<n>[一二两三四五六1-6])\s*[笔条]/u;
const prev = /前期|前一段|第一段/u;
const later = /后期|后一段|第二段/u;
const both = /前后两期|这两期|这两段|两个区间|两段|两期/u;
const samePeriod = /同期|期间|区间|这段|这两|两期|前期|后期/u;
const rowWords =
  /到底|还有|原编号|原流水|买卖|买入|卖出|申购|赎回|逐笔|每笔|一笔笔|证券|交易|流水|列出来|列出|列一下|记录|明细|成交价|成交|详情|交割单|账本|操作|数量|单价|金额|价格|费用|手续费|备注|查看|列表|显示|完整复盘|清仓|复盘|持有期|复算|成本|盈亏|收益|利润|余量|还剩|剩余|实际|多少|怎么|什么|为什么|理由|写了|有没有|全部|所有|每个|刚才|本页|单笔|第一段|第二段|前一段|后一段|前期|后期|同期|两个区间|前后两期|两期|两个|两段时间|两段|这段时间|这段|区间|期间|同时|分别|最近|最新|最早|最后|合计|一共|查询|查下|打开|展开|只看|具体|详细|完整|一下|帮我|请问|切换|改成|再看|之前|当时|这只|那只|那支|这支|该股|该账户|这个账户|那个账户|[这那该]一?[笔条]|[给把查单列出看选请我详细的呢元块钱还是啊呀在了想有和及与都它这那笔后股为中赚亏吗，。,？！?!、：:\s]/gu;
const types =
  /(?:这个|那个|该)账户|(?:股票|基金)(?:账户|账号)|个股|股票|基金|账户|账号/gu;
const rawCode = /(?<!\w)[LD]\d+(?!\w)/iu;
export const originalRef = /#|(?<!\w)C\d+-\d+/iu;
const net = /净买卖|净买入|净卖出/u;
const changeAccount =
  /^(?:只看|改看|换成|切换到|再看)(?:全部|所有|股票|基金)?(?:账户|账号)/u;
const aggregate = /合计|一共|总计|共计|总共|总额|总费用|总手续费/u;
const fee = /费用|手续费/u;
const listTopic = /交易|流水|明细|买卖|成交|交割单|逐笔|每笔/u;
const reset = /全部|所有/u;
const moreTerms =
  /已实现盈亏|已实现收益|净盈亏|净赚|净额|怎么计算|算出来|加仓|减仓|几次|几笔|几股|盈利|亏损|为什么|原因|核对|整个|从建仓到清仓|如何|分摊|多少股|哪些|哪几|只要|改看|换成|切换到|分别是|全部品种|所有品种|该证券|这次|吗|吧/gu;
const followsRow =
  /^(?:只看|再看|那|看)?(?:前期|后期|两期|这两段|买入|卖出|申购|赎回|金额|数量|单价|完整复盘|原流水|原编号|余量|还剩)(?:的|呢|吧|多少|几股|吗|[？?，。！!\s])*$/u;

export const invalidRow =
  "请从刚才的列表选择一个本页编号。流水用 L 编号，清仓记录用 D 编号。";
export const unknownFilter =
  "未能确认要查看的记录。请指定一个账户序号、证券全名或完整代码，或使用本页编号。";
export function backToReport(q: string) {
  return returnTo.test(q);
}
export function backToList(q: string) {
  return listBack.test(q);
}
export function needsPair(q: string) {
  return paired.test(q);
}
// A fresh dated P&L question leaves the replay. For example, the 亏 in
// 扭亏为盈 should not turn a new comparison into a follow-up about a sale.
function followsReplay(q: string, today: string, prior: Scope) {
  if (!(prior.windowRows?.replay && cycleTopic.test(q)) || wantsOne(q)) {
    return false;
  }
  return !(
    parseComparisonDates(q, today, prior.period) || parseThsPeriod(q, today)
  );
}

export function wantsWindow(q: string, today: string, prior?: Scope) {
  if (requestedCycle(q) !== undefined) {
    return Boolean(prior?.windowRows?.replay);
  }
  if (monthlyRequest.test(q)) {
    return false;
  }
  if (rawCode.test(q) || tradeTopic.test(q) || recent.test(q)) {
    return true;
  }
  if (!(prior?.period || prior?.comparison)) {
    return false;
  }
  if (
    detail.test(q) ||
    (samePeriod.test(q) && q.includes("买卖") && !net.test(q))
  ) {
    return true;
  }
  if (!prior.windowRows) {
    return false;
  }
  return (
    nextPage.test(q) ||
    previousPage.test(q) ||
    backToTimeline.test(q) ||
    returnTo.test(q) ||
    listBack.test(q) ||
    followsRow.test(q) ||
    stepTag.test(q) ||
    originalRef.test(q) ||
    comparisonTag.test(q) ||
    positionTag.test(q) ||
    changeAccount.test(q) ||
    followsReplay(q, today, prior)
  );
}

export function stripTag(q: string) {
  return q
    .replace(rowTag, " ")
    .replace(stepTag, " ")
    .replace(positionTag, " ")
    .replace(comparisonTag, " ");
}
export function recognized(q: string) {
  return !q
    .replace(ordinal, " ")
    .replace(recent, " ")
    .replace(types, " ")
    .replace(moreTerms, " ")
    .replace(rowWords, " ")
    .trim();
}
export function rowOrdinal(q: string) {
  const raw = ordinal.exec(q)?.groups?.n;
  if (!raw) {
    return;
  }
  return Number(raw) || "零一二三四五六".indexOf(raw.replace("两", "二"));
}
export function edgeOf(q: string): "oldest" | "latest" | undefined {
  const match = recent.exec(q);
  if (match) {
    return match[0].startsWith("最早") ? "oldest" : "latest";
  }
}

function action(q: string): Page["operation"] {
  if (
    q === "买入" ||
    q === "卖出" ||
    q === "申购" ||
    q === "赎回" ||
    q === "买卖"
  ) {
    return q;
  }
}
export function filters(q: string, prior?: Page) {
  const actions = q.match(operation) ?? [];
  const first = prev.test(q);
  const last = later.test(q);
  if (actions.length > 1 || (first && last)) {
    return unknownFilter;
  }
  let side = prior?.side;
  if (first || last) {
    side = first ? "earlier" : "later";
  } else if (both.test(q)) {
    side = undefined;
  }
  const op = action(actions[0] ?? "");
  const keep = prior && !op && !listTopic.test(q) && !closeTopic.test(q);
  if (keep) {
    return {
      kind: prior.kind,
      side,
      operation:
        reset.test(q) && !changeAccount.test(q) ? undefined : prior.operation,
    };
  }
  const kind = closeTopic.test(q) ? ("cleared" as const) : ("trades" as const);
  if (kind === "cleared" && op) {
    return unknownFilter;
  }
  return { kind, side, operation: op };
}
export function asksTotalFees(q: string) {
  return aggregate.test(q) && fee.test(q);
}
export function requestedAction(q: string) {
  const actions = q.match(operation) ?? [];
  return actions.length > 1 ? null : action(actions[0] ?? "");
}
export function isRowFollowUp(q: string, page: Page) {
  if (rowTag.test(q) || ordinal.test(q) || stepTag.test(q)) {
    return true;
  }
  if (recent.test(q) || listBack.test(q)) {
    return false;
  }
  if (page.replay && cycleTopic.test(q)) {
    return true;
  }
  return (
    detail.test(q) ||
    Boolean(
      page.selected &&
        followsRow.test(q) &&
        !samePeriod.test(q) &&
        !q.match(operation)
    )
  );
}
