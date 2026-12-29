import { createTool } from "@mastra/core/tools";
import type { createDeepSeekChat } from "@milo/agent";
import type {
  ChatRequest,
  ChatResponse,
  LedgerAccountList,
} from "@milo/contracts";
import { createLedgerRepository } from "@milo/db";
import {
  analyzePortfolio,
  Decimal,
  isAllocationScenarioRequest,
  isHoldScenarioRequest,
  isInvestigationRequest,
  isPeriodicRequest,
  isPersonalMemoryRequest,
  isTradeHabitRequest,
} from "@milo/domain";
import { z } from "zod";
import { chatHoldings } from "./chat-holdings.js";
import {
  allocationHint,
  holdHint,
  investigationHint,
  modelHistory,
  periodicHint,
} from "./chat-privacy.js";
import { habitHint, memoryHint } from "./research-reply.js";

type Conversation = Pick<
  ReturnType<typeof createDeepSeekChat>,
  "replyToHoldings"
>;
type Database = Parameters<typeof createLedgerRepository>[0];
const selectionSchema = z.strictObject({
  view: z.enum(["summary", "positions"]).default("summary"),
  offset: z.int().nonnegative().default(0),
  accountNumber: z.int().positive().optional(),
  instrument: z.string().trim().min(1).max(100).optional(),
});
type Selection = z.infer<typeof selectionSchema>;
const filingReference = /(?<!\w)F\s*\d+(?!\w)/iu;
const filingReview =
  /财报|财务(?:报告|报表)|业绩(?:报告|快报|预告)|披露|公告|季报|年报|中报|(?:年度|半年度|季度|定期)报告/u;
const mandateReview =
  /委托|研究问题|待判断|(?:跟踪|追踪|复查)的?(?:问题|进度|状态|情况|结果|记录|频率|这家公司|该公司)|(?:投资|持仓|持有|买入)的?(?:理由|逻辑|判断|依据|假设|决策)|(?:当时|之前|当前|我的|本次|上次|个人)的?(?:判断|理由)/u;
const filingEnglish =
  /\b(?:filings?|disclosures?|mandates?|(?:earnings|financial|quarterly|annual)[\s-]+(?:reports?|statements?|results?|releases?)|investment[\s-]+(?:thes(?:is|es)|rationales?|reasons?)|10-[kq]|20-f|6-k)\b/iu;
const needsTransactions =
  /流水|历史交易|交易记录|交易明细|交易列表|交割单|逐笔|每笔|买入|卖出|买卖|申购|赎回|成交|持仓成本|成本价|盈亏|收益率|赚了|亏了|分红金额|已实现收益|profit|loss|cost basis|trade history/iu;
const tradeTimeline =
  /时\s*间\s*[线轴]|交易全程|完整交易|整个持有期|持有期复盘|\btime[\s-]*lines?\b/iu;
const reviewReference =
  /(?<!\w)(?:[LDRT]\d+|B[1-9]\d{0,6})(?!\w)|(?:#|(?<![a-z])C)\s*\d+\s*[-–—]\s*\d+(?!\w)/iu;
const trendPeriod =
  /(?:最近|过去|近|连续|这|前)\s*[零〇一二两三四五六七八九十百千\d]+\s*(?:个\s*)?(?:完整的?\s*)?(?:自然)?(?:交易日|天|日|周|星期|月|季度?|年|期)|第\s*[一二两三四五六七八九十\d]+\s*期|多期|首期|末期|最后\s*[一1]\s*期/u;
const trendFilter =
  /拖累|[正负](?:贡献|收益)|(?:收益|盈亏|损益|贡献)为[正负]|(?:亏损?|赔钱|盈利|赚).{0,16}(?:减少|扩大|缩小|增加|收窄|加剧|越来越|下降|下滑|改善|好转|恶化|变差|[少小多大]|缩减|增长|上升)/u;
const trendPhrase =
  /持续|连续|一直|始终|不断|(?:逐|每|按)个?(?:自然)?(?:[期年季月周日天]|星期)|正在|只看|的(?:呢|有哪些|[？?]|$)/u;
const trendMetric =
  /盈利|亏损|获利|赔钱|赚|亏|正向|贡献|[都均]有收益|为正|为负|改善|好转|回升|增长|增加|提高|上升|变好|变大|向好|提升|上行|走高|好起来|下降|恶化|下滑|变差|变坏|走低|减少|下行/u;
const tradeFollowup =
  /费用|手续费|备注|当时怎么想|完整复盘|[这那该]一?笔|(?:最近|最新|最后|最早)(?:的)?[一1]笔|第\s*[一二三四五六七八九十\d]+\s*笔/u;
const comparisonReview =
  /两期|两个区间|两段时间|同期|同比|环比|收益归因|扭亏|盈转亏|亏转盈|从赚到亏|从亏到赚|加仓|减仓|清仓|平仓|建仓|含费成本|剩余成本/u;
const positionChart =
  /仓位(?:图|拆分|分解|对比图|走势)|持仓走势|总资产分母|期[初末]的?(?:仓位|持仓|持股|市值|股数|数量|总资产)|[加减]过仓|增持|减持|净买|净卖/u;
const positionReference = /(?<!\w)P\d+(?!\w)/iu;
const positionMetric =
  /仓位|持仓|持股|权重|占比|比重|市值|股价|市价|价格|股数|数量|总资产|分母/u;
const positionChange =
  /变[化动了多少大小高低轻重]|增减|增加|减少|下降|上升|提升|提高|降低|涨跌|上涨|下跌|[涨跌升降]了|上下浮动/u;
const positionEffect =
  /(?:单位市值|股价|市价|价格|股数|数量|总资产|分母)(?:的|各|分别)?(?:影响|效应|贡献|带来|导致)|(?:影响|贡献|带来|导致).{0,12}百分点/u;
const positionEnglish =
  /\b(?:positions?|holdings?|weights?)[\s-]+(?:changes?|deltas?|movements?|history)\b|\bposition[\s-]+charts?\b/iu;
const calendarReview =
  /日历|日收益(?!债券|基金)|(?:盈利|亏损?|获利|(?<!固定)收益|损益|赚钱?|赔钱)(?:最[高低多少大小])?(?:交易)?日(?!期)/u;
const calendarDay =
  /(?:单|每|按|逐|当|该|这|那|哪|几|一)个?(?:交易)?[日天]|几号|日度/u;
const curveReview =
  /回撤|(?:收益|净值|资金|资产|回报|业绩)(?:指数)?的?(?:曲线|走势|趋势|折线)|净值变化|水下时间|高水位|回本日|(?:返回|回到|查看|看看|重看)(?:刚才的?|原来的?)?曲线/u;
const curveEnglish =
  /\b(?:(?:max(?:imum)?[\s_-]*)?draw[\s_-]*downs?|max(?:imum)?[\s_-]*dd|peak[\s-]+to[\s-]+trough|(?:nav|returns?|equity|net asset value|performance)[\s-]+(?:curve|trend|chart)s?)\b|\bmdd\b(?=\s*(?:是?多少|多大|[?？]|$))/iu;
const drawdownTiming =
  /峰谷|谷底|峰值|(?:恢复|收复|修复)日|(?<![当目])前高|(?:恢复|修复|收复|重回|重返|回到).{0,10}高点|(?:哪一?[天日]|几号|何时|什么时候|多久).{0,10}(?:跌|见顶|见底|触底|恢复|修复|收复|回本)|(?:恢复|修复)(?:了吗|了没|了多久|了多少)/u;
const pastWindow = /期间|[这那]段(?:时间|日子)|当时|那时/u;
const pastActivity = /操作|造成|导致|下跌|损失|做了什么/u;
// Exchange names, exchange-traded funds and tradable balances describe a snapshot.
const datedTrade = /(?<!可|能|可以)交易(?!所|型|日|市场|代码|币种)/u;
const dateSpaces = /(?<=\d)\s+(?=[年月日号])|(?<=[年月])\s+(?=\d)/gu;
const dayOfMonth = /[一二两三四五六七八九十\d]{1,3}\s*[日号]/gu;
const period =
  /(?<![\d#])(?:\d{4}[-/]\d{1,2}(?:[-/]\d{1,2})?|(?:\d{4}年?|今年|去年)?Q[1-4](?!\w)|(?:\d{4}年|今年|去年)?(?:\d{1,2}月|第?[一二三四1-4]季度)|\d{4}年)|[零〇一二三四五六七八九]{4}年|[一二两三四五六七八九十]{1,2}月|年初至今|[今去前]年|(?:上[上一]?个?|本|这个?)(?:周|星期|月|季度?)|[今昨前][日天]/giu;
const compareVerb =
  /相比|对比|比较|相较|(?<![a-z])vs(?![a-z])|(?<![占配])比(?![亚特例率重值])/iu;
const selectedReport = /所选月|选中月|当月|该月|月报|这段时间|这个区间/u;
const periodResult =
  /(?<!固定)收益(?!债券|基金)|损益|赚|亏|盈利|获利|赔钱|利润|回报|归因|贡献|拖累|净值|分红|表现|仓位变化|持仓变化/u;

function asksAboutDrawdown(question: string, compact: string) {
  return (
    curveEnglish.test(question) ||
    curveReview.test(compact) ||
    drawdownTiming.test(compact) ||
    (pastWindow.test(compact) &&
      (pastActivity.test(compact) ||
        datedTrade.test(compact) ||
        periodResult.test(compact)))
  );
}

// A current snapshot can show the weights, but changes and their causes
// require historical snapshots and transactions.
function asksAboutPositionChange(question: string, compact: string) {
  return (
    positionChart.test(compact) ||
    positionReference.test(question) ||
    positionEffect.test(compact) ||
    positionEnglish.test(question) ||
    (positionMetric.test(compact) && positionChange.test(compact))
  );
}

// This is a privacy guard, not a date parser. Even an invalid pair of periods
// belongs in local review. A current snapshot can still compare instruments.
function needsHistory(question: string, compact: string) {
  if (
    needsTransactions.test(question) ||
    tradeTimeline.test(question) ||
    reviewReference.test(question) ||
    trendPeriod.test(question) ||
    trendFilter.test(question) ||
    (trendPhrase.test(question) && trendMetric.test(question)) ||
    tradeFollowup.test(question) ||
    calendarReview.test(question) ||
    asksAboutDrawdown(question, compact) ||
    comparisonReview.test(question)
  ) {
    return true;
  }
  const dates = question.replace(dateSpaces, "").match(period);
  const days = question.match(dayOfMonth)?.length ?? 0;
  // Lists such as 十二月十四日、十五日和十六日 only mention a month once.
  if (dates && days > 1) {
    return true;
  }
  // “9月24日到30日” only names the month once. A single time reference
  // also suffices for performance questions, unlike current holdings queries.
  if (
    (periodResult.test(question) || datedTrade.test(question)) &&
    (dates ||
      days > 0 ||
      calendarDay.test(question) ||
      selectedReport.test(question))
  ) {
    return true;
  }
  return Boolean(dates && (dates.length > 1 || compareVerb.test(question)));
}

function localReviewHint(content: string): string | undefined {
  if (isHoldScenarioRequest(content)) {
    return holdHint;
  }
  if (isAllocationScenarioRequest(content)) {
    return allocationHint;
  }
  if (isPeriodicRequest(content)) {
    return periodicHint;
  }
  if (isInvestigationRequest(content)) {
    return investigationHint;
  }
  if (isPersonalMemoryRequest(content)) {
    return memoryHint;
  }
  if (isTradeHabitRequest(content)) {
    return habitHint;
  }
  // Full-width references and digits also occur in Chinese input methods.
  const question = content.normalize("NFKC");
  const compact = question.replaceAll(/\s+/gu, "");
  // Filing references belong to the allocation view, even when the question
  // also mentions trades or changes in position size.
  if (
    filingReference.test(question) ||
    filingReview.test(compact) ||
    mandateReview.test(compact) ||
    filingEnglish.test(question)
  ) {
    return "请点「本机复盘」→「查看持仓分布」，再问「持仓财报」。Milo 会在本机查找已收录的披露和跟踪记录。";
  }
  if (asksAboutPositionChange(question, compact)) {
    return "请点「本机复盘」选择月份，再问「仓位变化图」。核对仓位变化需要区间内的交易流水和期初、期末的持仓快照。";
  }
  if (needsHistory(question, compact)) {
    return "当前持仓快照缺少历史成交和资金流水。请点「本机复盘」选择月份，可查交易时间线、交易流水和清仓记录，也可查看盈亏日历、收益曲线和最大回撤，比较两期或多期盈亏。";
  }
}

function anonymize(
  messages: ChatRequest["messages"],
  snapshot: LedgerAccountList
) {
  // Names and ledger keys are never tool arguments. If an owner types one,
  // replace the known alias with the same one-based snapshot number.
  const aliases = snapshot.accounts
    .flatMap(({ externalId, name }, i) => {
      const number = `账户 ${i + 1}`;
      const rawId = externalId.slice(externalId.indexOf(":") + 1);
      return [name, externalId, rawId.length >= 4 ? rawId : ""]
        .filter(Boolean)
        .map((value) => ({ value, number }));
    })
    .sort((a, b) => b.value.length - a.value.length);
  return messages.map(({ role, content }) => ({
    role,
    content: aliases.reduce(
      (text, { value, number }) => text.replaceAll(value, number),
      content
    ),
  }));
}

function evidence(snapshot: LedgerAccountList, selection: Selection) {
  const result = chatHoldings(snapshot, selection);
  if (!("accountCount" in result)) {
    return result;
  }
  const accounts = snapshot.accounts.filter(
    (_, i) => !selection.accountNumber || selection.accountNumber === i + 1
  );
  const { groups, warnings } = analyzePortfolio({ ...snapshot, accounts });
  if ("positions" in result) {
    const positions = result.positions.map((row) => {
      const group = groups.find(
        (item) => item.currency === row.currency?.toUpperCase()
      );
      const total = group?.total;
      const weightPercent =
        total && row.marketValue && new Decimal(total).gt(0)
          ? new Decimal(row.marketValue).times(100).div(total).toFixed(2)
          : null;
      return { ...row, weightPercent };
    });
    return {
      ...result,
      warnings,
      positions,
      weightBasis: "本行市值占所选账户范围内同币种全部持仓市值的百分比。",
    };
  }
  return {
    ...result,
    warnings,
    totalsIncomplete:
      result.totalsIncomplete || groups.some((group) => group.total === null),
    byCurrency: groups.map((group) => ({
      currency: group.currency,
      marketValue: group.total,
      topThreePercent: group.topThreePercent,
      topPositions: group.positions
        .slice(0, 3)
        .map(({ symbol, name, marketValue, weightPercent }) => ({
          symbol,
          name,
          marketValue,
          weightPercent,
        })),
    })),
  };
}

export async function answerFromSnapshot(
  request: ChatRequest,
  signal: AbortSignal,
  conversation: Conversation | undefined,
  snapshot: LedgerAccountList
): Promise<ChatResponse> {
  signal.throwIfAborted();
  if (!request.holdingsOnly || request.local) {
    throw new Error("Expected a holdings-only question.");
  }
  const hint = localReviewHint(request.messages.at(-1)?.content ?? "");
  if (hint) {
    return { text: hint };
  }
  if (snapshot.source !== "ths" || !snapshot.importedAt) {
    return { text: "还没有可用的同花顺持仓快照。请先授权并导入当前持仓。" };
  }
  if (
    !snapshot.accounts.some(
      (account) => account.holdingsImported && account.holdings.length > 0
    )
  ) {
    return { text: "本次同花顺快照没有可供分析的持仓明细。" };
  }
  if (!conversation) {
    return { text: "请先配置 DeepSeek 密钥和模型，再询问持仓。" };
  }
  let read = false;
  const readHoldings = createTool({
    id: "read_holdings",
    description:
      "只读本次同花顺持仓。summary 返回按币种汇总的市值与前三项占比，positions 返回持仓明细、数量和占比，可用 instrument 按名称或代码筛选。accountNumber 仅限本次快照序号。每页最多八行，使用 nextOffset 读取必要的后续页。",
    inputSchema: selectionSchema,
    execute: (selection) => {
      signal.throwIfAborted();
      const data = evidence(snapshot, selection);
      read = true;
      return Promise.resolve(data);
    },
  });
  const { messages } = modelHistory(request.messages, (text) =>
    Boolean(localReviewHint(text))
  );
  const reply = await conversation.replyToHoldings(
    anonymize(messages, snapshot),
    readHoldings,
    signal
  );
  signal.throwIfAborted();
  return read
    ? { text: reply.text }
    : {
        text: "本次未能从同花顺持仓快照核实答案。请说明要查看的证券或持仓范围。",
      };
}

export async function replyToHoldings(
  request: ChatRequest,
  signal: AbortSignal,
  conversation: Conversation | undefined,
  db: Database
) {
  signal.throwIfAborted();
  // All pagination for this answer refers to exactly one version of the ledger.
  const snapshot = await createLedgerRepository(db).listAccounts("local");
  return answerFromSnapshot(request, signal, conversation, snapshot);
}
