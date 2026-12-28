import type { IssuerKey, WatchMetric } from "@milo/contracts";
import {
  isAllocationScenarioRequest,
  matchQuestionIssuer,
  namedIssuer,
} from "@milo/domain";

export interface ChatTurn {
  recentUserTexts?: readonly string[];
  requestId?: string;
  userText: string;
}

function lastTopic(turn: ChatTurn) {
  const prior =
    turn.recentUserTexts?.filter((text) => text !== turn.userText).at(-1) ?? "";
  return isAllocationScenarioRequest(prior) ? "" : prior;
}

// The model cannot authorize a persistent edit. Require a first-person command in
// the current trusted turn; previous turns may identify its subject only.
const requestPrefix =
  /^(?:(?:请|請|麻烦|能不能|可不可以|可以|帮我|幫我|给我|替我|想让你|我想让你|我希望你|我想请你|你来|你|以后|以後|从现在起|帮忙|那就|那|please\b|could you\b|can you\b|i want you to\b)[\s，,]*)+/iu;
const cadencePrefix =
  /^(?:(?:每[天日周週月季年]|每星期|长期|長期|持续|持續|定期|daily|weekly|every (?:day|week))[\s，,]*)+/iu;
const hypothetical =
  /^(?:如果|假如|假设|假設|假装|举例|比如|不要|不用|先别|怎么|如何|翻译|解释|演示|说明|if |what if |suppose|explain|translate|do not|don.t )/iu;
const inquiry =
  /(?:有必要|可行|行不行|值不值|有没有意义|会怎么样|有什么用|是什么意思|有什么好处|is it worth|what does it mean|worthwhile)/iu;
const preferenceReference =
  /刚才|刚说|上述|上一条|前面|that preference|what i just said/iu;
export function quotedPreference(turn: ChatTurn, value: string) {
  return (
    turn.userText.includes(value) ||
    (preferenceReference.test(turn.userText) && lastTopic(turn).includes(value))
  );
}
const pastOrQuestion =
  /^(?:记住|保存|跟踪|导入|刷新|同步)(?:过|過|了没|了沒|了吗|了嗎|了哪|了什么|的(?:是什么|有哪些|什么))|(?:了吗|了嗎|过吗|過嗎)[？?]?$/u;
const savePreference =
  /^(?:(?:把|将)(?:我的)?(?:投资)?(?:原则|偏好|期限|风格))?(?:记住|记下|记着|记一下|记下来|记到|記住|保存|存下|存为|存成|设为|设置|列入|写入|写进|更新|改成|改为|remember\b|save\b|record\b|set my\b|update my\b)/iu;
const saveSuffix =
  /[，,。；]\s*(?:请)?(?:帮我|给我)(?:记住|记下|记着|记一下|保存)(?:这一点|这条|这个|下来)?[。！!]?$/u;
const track =
  /^(?:跟踪|跟进|跟蹤|追踪|追蹤|盯着|盯住|新建.{0,10}委托|创建.{0,10}委托|建立.{0,10}委托|建.{0,6}委托|track\b|monitor\b|keep (?:an eye|track)\b|watch\b|create .{0,12}mandate|start tracking)/iu;
const mandateInquiry =
  /(?:委托|委託|任务|任務)(?:的)?(?:有哪些|有哪几|有几|有多少|是否|是不是|还在|還在|现在怎么样|现在什么状态|进度如何|状态如何)/u;
const periodicCheck =
  /^(?:检查|核对|留意|关注|看一下|看一眼|监测|check\b|review\b)/iu;
const standing =
  /每天|每日|每周|每週|每星期|长期|長期|持续|持續|定期|daily|weekly|every (?:day|week)/iu;
const oneOff =
  /只(?:查|看|跟踪|跟进)?这一次|一次性|先不建|不用.{0,5}委托|just this once|one.off/iu;
// A model cannot turn a CSV instruction, a question, a negation, or a
// reference to a prior message into a fresh authorization to replace holdings.
const refresh =
  /^(?:(?:从|使用|通过|用)同花[顺順](?:投资记账本)?(?:中|里)?)?(?:重新)?(?:导入|導入|同步|刷新|更新|重拉|拉取|连接到?|授[权權]|connect\b|authorize\b|import\b|refresh\b|sync\b)/iu;
const ledger =
  /持[仓倉股]|[賬账帳帐][户戶]|仓位|同花[顺順]|[账賬]本|holdings?|positions?|portfolio|ledger|tonghuashun/iu;
const refreshWords =
  /同花[顺順]|投资|记[账賬]本|[账賬]本|[賬账帳帐][户戶]|持[仓倉股]|仓位|一下|当前|最新|全部|所有|今天|我的|快照|明细|数据|股票|基金|从|的|中|里|吧|到|下|\b(?:my|current|latest|all|from|to|the|tonghuashun|holdings?|positions?|portfolio|ledger|account|snapshot|please)\b|\s+|[。.!！]$/giu;
const namedSource = /同花[顺順]|\btonghuashun\b/iu;

export function namesTonghuashun(turn: ChatTurn) {
  return namedSource.test(turn.userText.normalize("NFKC"));
}

export function permitsWrite(
  action: "preference" | "refresh" | "mandate",
  turn: ChatTurn
) {
  return Boolean(turn.requestId) && requestsWrite(action, turn);
}

export function requestsWrite(
  action: "preference" | "refresh" | "mandate",
  turn: ChatTurn
) {
  const original = turn.userText.trim();
  const text = original
    .replace(requestPrefix, "")
    .replace(cadencePrefix, "")
    .replace(requestPrefix, "");
  if (
    isAllocationScenarioRequest(original) ||
    hypothetical.test(original) ||
    hypothetical.test(text) ||
    inquiry.test(text) ||
    pastOrQuestion.test(text)
  ) {
    return false;
  }
  if (action === "preference") {
    return savePreference.test(text) || saveSuffix.test(original);
  }
  if (action === "refresh") {
    const command = text.normalize("NFKC");
    return (
      refresh.test(command) &&
      ledger.test(command) &&
      command.replace(refresh, "").replace(refreshWords, "") === ""
    );
  }
  return (
    !(oneOff.test(original) || mandateInquiry.test(text)) &&
    (track.test(text) || (standing.test(original) && periodicCheck.test(text)))
  );
}

const cikHint = /\bCIK\s*[:：#]?\s*(?<cik>\d{1,10})\b/giu;
export function issuerInText(text: string): IssuerKey | null {
  const known = namedIssuer(text) ?? matchQuestionIssuer(text);
  const cikValues = [
    ...new Set(
      Array.from(text.matchAll(cikHint), ([, code]) => code?.padStart(10, "0"))
    ),
  ];
  if (cikValues.length === 0) {
    return (
      known &&
      (known.source === "sec"
        ? { source: "sec", issuerId: known.issuerId }
        : { source: "smic", issuerId: known.issuerId })
    );
  }
  const [issuerId] = cikValues;
  return cikValues.length === 1 &&
    issuerId &&
    Number(issuerId) > 0 &&
    (!known || (known.source === "sec" && known.issuerId === issuerId))
    ? { source: "sec", issuerId }
    : null;
}

const priorSubject =
  /它|这家|该公司|上面|这[个项只家]|那[个项只家]|刚才|刚提到|相同|(?:跟踪|跟进|关注|核对|盯着)(?:一下|起来)?[吧。！!]?$/u;
export function mandateSubject(turn: ChatTurn) {
  const current = turn.userText.trim();
  const issuer = issuerInText(current);
  if (issuer) {
    return { issuer, question: current };
  }
  const previous = lastTopic(turn);
  const previousIssuer = priorSubject.test(current) && issuerInText(previous);
  return previousIssuer
    ? { issuer: previousIssuer, question: [previous, current].join("\n") }
    : null;
}

const unsupportedCadence =
  /每[月季年]|每\s*\d|小时|分钟|\d\s*点|monthly|quarterly|yearly|hourly|every \d|at \d/iu;
const daily = /每天|每日|daily|every day/iu;

export function mandateCadence(text: string) {
  if (unsupportedCadence.test(text)) {
    return null;
  }
  return daily.test(text) ? "daily" : "weekly";
}

// A condition has to be an explicit instruction in this turn. Keep its period
// separate from the research question (e.g. margin QoQ, cash flow YoY).
const reviewSuffix =
  /[，,。；;]\s*(?:若|如果|当)?(?<metric>营收|营业收入|毛利率|经营现金流|经营活动现金流量净额)同比下降(?:时)?[，,\s]*(?:请)?优先复查[。！!]?$/u;
const requestedAlert =
  /优先复查|提醒我|推送|通知我|发消息|alert me|notify me/iu;
const watchNames: Record<string, WatchMetric> = {
  营收: "revenue",
  营业收入: "revenue",
  毛利率: "grossMargin",
  经营现金流: "operatingCashFlow",
  经营活动现金流量净额: "operatingCashFlow",
};
export function mandateResearch(turn: ChatTurn, question: string) {
  const match = reviewSuffix.exec(turn.userText.trim());
  if (!match?.groups?.metric) {
    return requestedAlert.test(turn.userText) ? null : { question };
  }
  const main = question.slice(0, -match[0].length).trim();
  const watchMetric = watchNames[match.groups.metric];
  if (!(watchMetric && main) || requestedAlert.test(main)) {
    return null;
  }
  return { question: main, watchMetric };
}
