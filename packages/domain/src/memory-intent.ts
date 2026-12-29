import { isInvestigationRequest } from "./investigation-intent.js";
import { isTradeTimingRequest } from "./timing-intent.js";

// This is a routing and privacy check only. A separate local command must
// validate the specific memory and requested edit before anything is saved.
const reference = /(?<!\w)M\s*\d+(?!\w)/iu;
const memory =
  /(?:个人|我的|长期|本机|所有|全部)记忆|记忆(?:列表|清单|管理|里|中|有哪些|[。?!]|$)|(?:你|还)记得(?:关于)?我|你(?:都|还)?记得(?:什么|哪些|啥)/u;
const remember = /记住|记下|记着|记一下/u;
const researchNote = /投资理由|持有理由|投资逻辑|投资判断|公告判断|披露判断/u;
const preference =
  /我[的有]?(?:哪些|什么)?(?:选股|投资)?(?:原则|偏好|期限|风格|标准|关注点)|我(?:更)?偏好|投资(?:原则|偏好|期限|周期|风格|标准)|研究标准|风险(?:偏好|承受能力|承受度|容忍度|偏好等级)|投资目标|理财目标|我的(?:财务|收益|长期)?目标(?!仓位|持仓|占比|权重)|(?:能够?|可以?)承受的?(?:最大)?回撤|(?:单个?|每个|各)账户(?:的)?最大回撤(?:不超过|不得超过|不高于|最多|上限)/u;
const inspect = /(?:查看|列出).{0,16}(?:记忆|原则|偏好|期限|规则)/u;
const rule =
  /(?:第[零〇一二两三四五六七八九十百\d]+|最[后新]一?|[上下这那]一?)条(?:原则|偏好|规则|改成|改为|替换为)|(?:忘记|忘掉|删除|删掉|纠正)(?:第[零〇一二两三四五六七八九十百\d]+|[上这那]一?)条[吧。?!]*$/u;
const positionLimit =
  /(?:持仓|仓位|持股|个股|单股|单只股票|单一标的)(?:占比|比例|权重)?(?:的)?上限/u;
const constraint =
  /(?:单只|单项|每只|单一|个股|单股)(?:股票|基金|标的|证券)?(?:持仓|仓位|持股)?(?:占比|比例|权重)?(?:不能超过|不要超过|不得超过|不超过|不高于|最多|至多|控制在|限制在|≤|<=)/u;
const filter = /哪些|哪[一几]?[只个]|有多少|有没有|是否|吗[?。!]*$/u;
const englishMemory =
  /\b(?:what do you know about me|my (?:personal |saved )?(?:memor(?:y|ies)|preferences?|principles?|rules?|risk tolerance|(?:research )?criteria)|(?:investment|investing) (?:principles?|preferences?|rules?|style|horizon|criteria)|personal memor(?:y|ies)|risk appetite|risk preference|(?:my |personal |investment |investing |financial )(?:financial |investment )?(?:goals?|objectives?)|risk tolerance|position (?:size )?(?:cap|limit)s?)\b/iu;
const englishEdit =
  /(?<!\bi )\bremember\b|\b(?:forget|delete|clear|remove|correct|edit|update|change|reset|erase)\b.{0,32}\b(?:memor(?:y|ies)|preferences?|principles?|rules?|horizon|habits?)\b/iu;

const style =
  /(?:操作|交易|买卖)风格|(?:历史|过往|过去)(?:的)?(?:投资|交易|买卖)?决策|决策质量/u;
const analysis =
  /根据|基于|结合|判断|交易|操作|分析|复盘|总结|回顾|评价|算算|过去|去年|今年|上个?月|最近|\d+年|历史|记录|流水/u;
const investing = /投资风格/u;
const englishStyle =
  /\b(?:trading style|(?:analy[sz]e|review|assess|summari[sz]e).{0,12}(?:investing|investment) style|past (?:trade|trading|investment) decisions)\b/iu;
export function isTradeStyleRequest(text: string) {
  const q = text.normalize("NFKC").replaceAll(/\s+/gu, "");
  return (
    style.test(q) ||
    (investing.test(q) && analysis.test(q)) ||
    englishStyle.test(text)
  );
}
const habitReference = /(?<!\w)[GE]\s*\d+(?!\w)/iu;
const frequency =
  /(?:操作|交易|买卖)(?:的)?(?:习惯|频率|频次|有多频繁|太多|过多|.{0,4}频繁)|(?:频繁|反复|重复|来回|过度)(?:地|的)?(?:交易|买卖|操作|买入|卖出|进出)|哪一?[天日](?:的)?(?:交易|买卖|操作)(?:笔数|次数)?最多/u;
const roundTrip =
  /(?:同日|当天|当日|日内|同一天|同一交易日).{0,12}(?:双向|双边买卖|又买又卖|既买又卖|先买后卖|先卖后买|买了又卖|卖了又买)/u;
const deviation =
  /原则(?:的)?(?:偏差|偏离|执行情况|遵守情况)|(?:偏离|违反|违背|背离).{0,8}原则/u;
const action = /操作|(?<!关联)交易(?!所|日|型|市场)|买卖|买入|卖出/u;
const adherence =
  /(?:符合|遵守|遵循|执行|对照|核对|检查|按照?).{0,8}原则|原则.{0,8}(?:核对|检查|复盘|对照|回顾|一致)/u;
const englishHabit =
  /\b(?:(?:trading|trade) (?:habits?|frequency|patterns?)|overtrad(?:e|ed|ing)|(?:frequent|repeated) trad(?:es|ing)|trad(?:e|ing) too (?:much|often)|how often (?:do|did) i trade|same[ -]day (?:round[ -]trips?|buying and selling)|(?:break|violate|follow|stick to) my (?:investment |trading )?(?:rules|principles))\b/iu;

// A personal limit is a memory, while checking past activity against it
// requires the selected month's trade records. Only explicit edits preempt
// questions about compliance, including those which mention a rule by name.
const tradingPeriod = /每天|每日|每个?交易日|单日|一天|每个?月|单月|一个月/u;
const tradeLimit =
  /(?:交易|买卖|操作)(?:次数|笔数|频率)?(?:的)?(?:不(?:得|要|能)?(?:超过|高于|多于|超)|上限|最多|至多|控制在|限制在|≤|<=)|(?:不(?:得|要|能)?超过|最多|至多|限制|只允许|只能)(?:[零一二两三四五六七八九十百\d]+[笔次])?(?:交易|买卖|操作)/u;
const avoidRoundTrip =
  /(?:不(?:允许|得|要|能)?|禁止|避免).{0,12}(?:双向交易|双向买卖|又买又卖|既买又卖)|(?:同日|当天|当日|日内|同一天|同一交易日).{0,10}(?:不(?:允许|得|要|能)?|禁止|避免)(?:进行)?双向/u;
const checkLimit =
  /核对|复盘|检查|对照|遵守|符合|违[反背]|偏离|哪一?[天日月]|\?/u;
const explicitEdit =
  /(?:忘记|忘掉|清空|清除|删除|删掉?|移除|纠正|更正|修改|调整|更新|替换|撤销|保存|新增|添加|设为|改为|改成).{0,16}(?:记忆|原则|偏好|期限|规则|习惯|频率|投资目标|理财目标|风格)|(?:记忆|原则|偏好|期限|规则|投资目标|理财目标|风格).{0,8}(?:改为|改成|设为|替换为)|^(?:我的?)?(?:投资原则|原则|研究标准)[:是为]/u;

function privateIntent(text: string) {
  const question = text.normalize("NFKC").trim().replaceAll(/\s+/gu, " ");
  const compact = question.replaceAll(" ", "");
  const limited =
    (tradingPeriod.test(compact) && tradeLimit.test(compact)) ||
    avoidRoundTrip.test(compact);
  if (
    reference.test(question) ||
    (remember.test(compact) && !researchNote.test(compact)) ||
    explicitEdit.test(compact) ||
    englishEdit.test(question) ||
    (limited && !filter.test(compact) && !checkLimit.test(compact))
  ) {
    return "memory";
  }
  if (
    limited ||
    habitReference.test(question) ||
    isTradeStyleRequest(question) ||
    isTradeTimingRequest(question) ||
    frequency.test(compact) ||
    roundTrip.test(compact) ||
    deviation.test(compact) ||
    (action.test(compact) && adherence.test(compact)) ||
    englishHabit.test(question)
  ) {
    return "habits";
  }
  if (isInvestigationRequest(question)) {
    return "investigation";
  }
  if (
    memory.test(compact) ||
    preference.test(compact) ||
    inspect.test(compact) ||
    rule.test(compact) ||
    positionLimit.test(compact) ||
    (constraint.test(compact) && !filter.test(compact)) ||
    englishMemory.test(question)
  ) {
    return "memory";
  }
}

export function isTradeHabitRequest(text: string): boolean {
  return privateIntent(text) === "habits";
}

export function isPersonalMemoryRequest(text: string): boolean {
  return privateIntent(text) === "memory";
}
