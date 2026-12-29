import type { ReviewScope } from "@milo/contracts";
import { readAccount, securityIn, symbolIssue } from "./review-query.js";
import type {
  Comparison,
  ComparisonEvidence,
  ComparisonScope,
} from "./ths-comparison-evidence.js";
import { textField } from "./ths-trade-detail.js";

type Scope = Extract<ReviewScope, { kind: "ths" }>;
const rise =
  /扭亏|亏转盈|(?:亏损?|赔钱?)(?:了|钱|变成|转为|到|转|变为|成|转成){1,5}(?:盈|赚钱?|正)|负转正/u;
const fall =
  /盈转亏|(?:盈利?|赚钱?)(?:了|钱|变成|转为|到|转|变为|成|转成){1,5}(?:亏|赔|负)|正转负/u;
const up = /改善|好转|增长|增加|变好|多赚|少亏|提升/u;
const down = /恶化|变差|减少|下降|下滑|少赚|多亏/u;
const all = /全部|所有|都看|不筛选|所有品种|盈亏|损益/u;
const gain = /赚钱?|盈利|获利|正贡献/u;
const loss = /亏损?|赔钱?|负贡献|拖累/u;
const equity = /股票|个股/u;
const category = /(?:基金|股票)(?:账户|账号)/gu;
const mixed = /(?:股票|个股).*基金|基金.*(?:股票|个股)/u;
export const accountRef = /该账户|这个账户|那个账户/u;
export const allAccounts = /(?:全部|所有|各|每个)账[户号]/u;
const allRows = /所有|全部|哪些|哪几只|哪只|各股|各个品种|不筛选/u;
const focus = /这只|那只|该股|这支|那支|它|该证券|这个证券|这一只|刚才那只/u;
const filterTerms =
  /从赚到亏|由赚到亏|由盈转亏|由亏转盈|从盈利变成亏损|赚钱|亏钱|扭亏为盈|扭亏|盈转亏|亏转盈|负转正|正转负|转负|转正|扭转|正贡献|负贡献|增多|改善|增长|好转|增加|变好|下降|提升|减少|恶化|变差|下滑|盈利|获利|亏损|赔钱|拖累|变成|变为|转成|转为|不筛选|所有|全部|都看|最多|最大|最少|最差|多赚|少亏|少赚|多亏/gu;
const terms =
  /两段时间|这两段|两个区间|区间|两期|前后|同期|期间|上面|这只|那只|那支|这支|这一只|这个|那个|同花顺|投资账本|该股|品种|标的|证券|股票|代码|个股|基金|账户|账号|收益|贡献|比较|变化|差距|差额|之间|相差|分别|盈亏|损益|归因|表现|情况|不同|变动|数据|差别|有何|多少|怎么|哪几只|哪些|哪只|哪一只|什么|排名|排行|查看|看看|继续|只看|再看|单看|分析|刚才|一下|帮我|请问|是否|没有|有没有|几次|账本|对比|明细|详细|详情|后期|结果|差异|直接|如何|怎么样|到底|变了|主要|还有|还是|原因|为什么|[的呢吗那我它请想有没和跟与了是啊吧呀从由到赚亏查各该看在转成盈及又一并最钱股，。,？！?!、：:\s]/gu;
const holdingTerms =
  /加过?仓|减过?仓|持股|仓位|持仓|还剩|余量|市值|持有|成本|净买入|净卖出|买卖|买入|卖出|单位|主动|市价|数量|几股|计算|核对|拆分|占比/gu;
export const comparisonTag = /(?<!\w)B(?<index>[1-9]\d{0,6})(?!\w)/iu;
export const positionIntent =
  /加过?仓|减过?仓|持股|仓位|持仓|还剩|余量|市值|持有|成本|净买入|净卖出|买卖|买入|卖出/u;
export const chooseComparison =
  "请回复上一页显示的一个 B 编号，或指定账户和证券全名或完整代码。";
const pick =
  /^(?:请|看|查看|打开|本页|详情|明细|这个|的|只看|[呢呀吧？?，。！!\s])*$/u;

function movement(text: string): Comparison["filter"] | undefined {
  const toGain = rise.test(text);
  const toLoss = fall.test(text);
  if (toGain || toLoss) {
    if (toGain && toLoss) {
      return "all";
    }
    return toGain ? "lossToGain" : "gainToLoss";
  }
  if (up.test(text) !== down.test(text)) {
    return up.test(text) ? "improved" : "declined";
  }
  if (all.test(text)) {
    return "all";
  }
  if (gain.test(text) !== loss.test(text)) {
    return gain.test(text) ? "gain" : "loss";
  }
}
function typeOf(text: string) {
  if (text.includes("基金")) {
    return "fund" as const;
  }
  return equity.test(text) ? ("stock" as const) : undefined;
}

function selectFilters(
  text: string,
  explicit: number | undefined,
  symbol: string | null | undefined,
  prior?: Scope
) {
  const accountType = typeOf(text.match(category)?.join(" ") ?? "");
  const kind = typeOf(text.replace(category, " "));
  const reset = allAccounts.test(text);
  const linked = focus.test(text);
  const request = movement(text);
  const account =
    explicit ?? (reset || accountType ? undefined : prior?.account);
  const asset = accountType ?? (reset || explicit ? undefined : prior?.asset);
  const instrument =
    kind ?? (symbol || allRows.test(text) ? undefined : prior?.instrument);
  const separate = Boolean(
    request || allRows.test(text) || kind || accountType
  );
  const inherit = linked || !separate;
  const selected = symbol ?? (inherit ? prior?.symbol : undefined);
  const filter =
    request ??
    (selected
      ? "all"
      : (prior?.comparison?.filter ?? prior?.direction ?? "all"));
  return {
    account,
    asset,
    instrument,
    filter,
    symbol: selected,
    market: !symbol && selected ? prior?.comparison?.market : undefined,
  };
}

export function comparisonSelection(
  evidence: ComparisonEvidence,
  question: string,
  prior?: Scope
): ComparisonScope | string {
  const { data, earlier, later } = evidence;
  const parsed = readAccount(question, data);
  if (typeof parsed === "string") {
    return parsed;
  }
  const { explicit, input } = parsed;
  const books = data.accounts.filter((_, i) => !explicit || i + 1 === explicit);
  const { text, symbol, ambiguous } = securityIn(input, books);
  if (
    mixed.test(text.replace(category, " ")) ||
    mixed.test(text.match(category)?.join(" ") ?? "")
  ) {
    return "请一次选择一种账户或品种类型，也可以问「全部账户的两期盈亏」。";
  }
  const {
    account,
    asset,
    instrument,
    filter,
    symbol: selected,
    market,
  } = selectFilters(text, explicit, symbol, prior);
  const unrecognized = text
    .replace(holdingTerms, " ")
    .replace(filterTerms, " ")
    .replace(terms, " ")
    .trim();
  if (
    ambiguous ||
    unrecognized ||
    (selected && textField(data, selected) === "含敏感信息，已隐藏")
  ) {
    return "无法唯一识别比较对象或指标。请指定证券全名、完整代码或账户序号，按两期盈亏金额比较。";
  }
  if (accountRef.test(text) && !account) {
    return chooseComparison;
  }
  if (
    focus.test(text) &&
    (!selected ||
      selected !== prior?.symbol ||
      account !== prior?.account ||
      (prior.instrument && instrument !== prior.instrument))
  ) {
    return chooseComparison;
  }
  if (account && asset && data.accounts[account - 1]?.kind !== asset) {
    return "账户类型与序号不符，请核对后再比较。";
  }
  if (selected && !market) {
    const eligible = data.accounts.filter(
      (b, i) => (!account || account === i + 1) && (!asset || asset === b.kind)
    );
    const issue = symbolIssue(eligible, selected, instrument, {
      position: positionIntent.test(text),
    });
    if (issue) {
      return issue;
    }
  }
  return {
    kind: "ths",
    view: "comparison",
    month: data.month,
    revision: data.revision,
    account,
    asset,
    instrument,
    symbol: selected,
    comparison: {
      earlier: earlier.period,
      later: later.period,
      filter,
      choices: [],
      market,
      snapshotAt: prior?.comparison?.snapshotAt,
    },
  };
}

export function wantsOne(text: string) {
  return focus.test(text);
}
export function pickIndex(text: string, prior: Comparison) {
  const index = Number(comparisonTag.exec(text)?.groups?.index);
  const rest = text
    .replace(comparisonTag, "")
    .replace(holdingTerms, "")
    .replace(terms, "");
  return prior.choices.includes(index) && pick.test(rest) ? index : undefined;
}
