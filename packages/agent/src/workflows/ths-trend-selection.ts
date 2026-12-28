import type { ReviewScope } from "@milo/contracts";
import {
  accountRef,
  allAccounts as resetAccount,
  wantsOne,
} from "./ths-comparison-selection.js";
import { itemMatches } from "./ths-contribution.js";
import { readAccount, securityIn, symbolIssue } from "./ths-review.js";
import { textField } from "./ths-trade-detail.js";
import {
  type Evidence,
  type Trend,
  type TrendScope,
  trendGroups,
} from "./ths-trend-report.js";

type Selection = Extract<ReviewScope, { kind: "ths" }>;
export const trendRef = /(?<!\w)R(?<index>\d+)(?!\w)/iu;
export const chooseTrend =
  "请从上一页选择一个 R 编号，或指定账户序号和证券全名或完整代码。";
const unknown =
  "无法唯一识别比较对象或指标。请指定账户序号、证券全名或完整代码，或问「只看持续拖累的股票」。";
const accountKind = /(?:股票|基金)(?:账户|账号)/gu;
const stock = /股票|个股/u;
const mixed = /(?:股票|个股).*基金|基金.*(?:股票|个股)/u;
const reset = /全部|所有|都看|不筛选|取消筛选|返回列表|回到列表/u;
const intersection = /并且|且|同时|既.+又|但/u;
const selectionWords =
  /这只|那只|这支|那支|这一只|该证券|这个证券|该股|它|哪个|那个|这个|账户|账号|品种|基金|股票|个股|标的|证券|代码|哪些|哪几只|哪几支|哪只|哪支|每个|刚才|全部|所有|各个|各自|分别|都看|不筛选|取消筛选|返回列表|回到列表|仅看|单看|只看|再看|查看|查询|看看|看一下|一下|继续|请问|帮我|显示|具体|详细|详情|明细|展开|有没有|如何|怎么样|情况|什么|[请问那还也我各看查它有没有了是的呢吗呀啊吧，。！？、,:：?!\s]/gu;
const metricWords =
  /收益归因|收益|归因|损益|盈亏|金额|贡献|表现|趋势|变化|对比|比较|分析|复盘|多期|各期|每期|各月|每月|各周|每周|每个月|每个?季度|每年|每天|每日|逐天|按天|逐季度|按季度|均|这些|连续|持续|一直|始终|正在|不断|逐期|逐月|走势|逐周|逐日|逐季|逐年|按月|按周|按日|按季|按年|分别|同时|并且|但是|但|而且|越来越|变得|是否|还有|多少|[在且或和与及跟既又都为比更]|[为变][正负]/gu;
const rules = [
  [
    "dragging",
    /拖累|亏损|亏钱|负贡献|负收益|(?:收益|盈亏|损益|贡献)为负|赔钱|(?<!盈)亏(?!损|钱)/gu,
  ],
  [
    "positive",
    /盈利|赚钱|获利|正贡献|正收益|(?:收益|盈亏|损益|贡献)为正|都有收益|均有收益|赚(?!钱)/gu,
  ],
  [
    "improving",
    /改善|好转|回升|增长|增加|提高|上升|变好|变大|向好|提升|上行|走高|好起来/gu,
  ],
  ["declining", /下降|恶化|下滑|变差|变坏|走低|减少|下行/gu],
] as const;

const repeatedDuration =
  /[一二两三四五六七八九十\d]+(?:个月|周|年|个?季度|天)(?=都|均|持续|连续|亏|赚|盈利|改善|拖累|下滑|恶化)/gu;
// Keep each signed change together. A request for shrinking losses OR
// growing profits must not require the same stock to satisfy both.
const signedChange =
  /(?<!盈)(?<sign>亏钱|亏损?|赔钱|盈利|赚钱?)(?:额|金额|幅度|得|的)?(?:持续|正在|在|逐期|逐月|逐季|逐周|逐年|不断|越来越){0,3}(?<direction>减少|下降|下滑|缩小|收窄|变少|变小|少|小|缩减|扩大|增大|增加|增长|上升|加剧|变多|变大|多(?!少)|大|改善|好转|恶化|变差)/gu;
const loss = /亏|赔/u;
const smaller = /减少|下降|下滑|缩小|收窄|少|小|缩减/u;
const improving = /改善|好转/u;
const worsening = /恶化|变差/u;
function signedFilter(sign: string, direction: string) {
  if (loss.test(sign)) {
    return smaller.test(direction) || improving.test(direction)
      ? "shrinkingLoss"
      : "growingLoss";
  }
  return smaller.test(direction) || worsening.test(direction)
    ? "shrinkingGain"
    : "growingGain";
}

function requestedFilters(question: string, prior?: Trend, explicit = false) {
  const filters = new Set<Trend["filters"][number]>();
  const input = explicit ? question.replace(repeatedDuration, " ") : question;
  let rest = input.replace(
    signedChange,
    (_, sign: string, direction: string) => {
      filters.add(signedFilter(sign, direction));
      return " ";
    }
  );
  for (const [key, pattern] of rules) {
    if (rest.search(pattern) !== -1) {
      filters.add(key);
      rest = rest.replace(pattern, " ");
    }
  }
  if (rest.replace(metricWords, " ").replace(selectionWords, " ").trim()) {
    return;
  }
  if (filters.size) {
    return {
      filters: [...filters],
      matchAll:
        intersection.test(input) && filters.size > 1
          ? (true as const)
          : undefined,
    };
  }
  if (prior && !reset.test(question)) {
    return { filters: prior.filters, matchAll: prior.matchAll };
  }
  return { filters: [] };
}
function kind(text: string) {
  if (text.includes("基金")) {
    return "fund" as const;
  }
  return stock.test(text) ? ("stock" as const) : undefined;
}

function validFocus(
  text: string,
  selected: string | undefined,
  account: number | undefined,
  instrument: TrendScope["instrument"],
  prior?: Selection
) {
  if (!wantsOne(text)) {
    return true;
  }
  return (
    selected &&
    account === prior?.account &&
    selected === prior?.symbol &&
    (!prior.instrument || instrument === prior.instrument)
  );
}

function readTarget(evidence: Evidence, q: string) {
  const { data } = evidence;
  const parsed = readAccount(q, data);
  if (typeof parsed === "string") {
    return parsed;
  }
  const { explicit, input } = parsed;
  const books = data.accounts.filter((_, i) => !explicit || i + 1 === explicit);
  const { text, symbol, ambiguous } = securityIn(input, books);
  const labels = text.match(accountKind)?.join(" ") ?? "";
  const types = text.replace(accountKind, " ");
  if (ambiguous || mixed.test(labels) || mixed.test(types)) {
    return unknown;
  }
  return { explicit, text, labels, types, symbol };
}

function target(evidence: Evidence, q: string, prior?: Selection) {
  const result = readTarget(evidence, q);
  if (typeof result === "string") {
    return result;
  }
  const { explicit, text, labels, types, symbol } = result;
  const { data } = evidence;
  const account =
    explicit ??
    (resetAccount.test(text) || labels ? undefined : prior?.account);
  const asset =
    kind(labels) ??
    (resetAccount.test(text) || explicit ? undefined : prior?.asset);
  if (
    (accountRef.test(text) && !account) ||
    (account && asset && data.accounts[account - 1]?.kind !== asset)
  ) {
    return unknown;
  }
  const instrument =
    kind(types) ?? (symbol || reset.test(text) ? undefined : prior?.instrument);
  const selected = symbol ?? (wantsOne(text) ? prior?.symbol : undefined);
  if (!validFocus(text, selected, account, instrument, prior)) {
    return chooseTrend;
  }
  const market =
    selected && selected === prior?.symbol ? prior.trend?.market : undefined;
  return { account, asset, instrument, selected, market, text };
}

export function trendSelection(
  evidence: Evidence,
  q: string,
  prior?: Selection
): TrendScope | string {
  const result = target(evidence, q, prior);
  if (typeof result === "string") {
    return result;
  }
  const { account, asset, instrument, selected, market, text } = result;
  const { data, windows } = evidence;
  const requested = requestedFilters(
    text,
    selected ? undefined : prior?.trend,
    !prior?.trend
  );
  if (!requested) {
    return unknown;
  }
  if (selected) {
    if (textField(data, selected) === "含敏感信息，已隐藏") {
      return unknown;
    }
    const eligible = data.accounts.filter(
      (b, i) => (!account || i + 1 === account) && (!asset || asset === b.kind)
    );
    const issue = symbolIssue(eligible, selected, instrument);
    if (issue && !market) {
      return issue;
    }
  }
  return {
    kind: "ths",
    view: "trend",
    offset: 0,
    revision: data.revision,
    month: data.month,
    account,
    asset,
    instrument,
    symbol: selected,
    trend: {
      ...requested,
      periods: windows.map((w) => w.period),
      market,
      choices: [],
    },
  };
}

export function focusedTrend(
  evidence: Evidence,
  scope: TrendScope,
  q: string
): TrendScope | string {
  const tag = trendRef.exec(q);
  if (!tag && scope.symbol) {
    return scope;
  }
  const { choices } = scope.trend;
  if (!tag && choices.length !== 1) {
    return chooseTrend;
  }
  const index = tag ? Number(tag.groups?.index) : choices[0];
  if (
    !(index && choices.includes(index)) ||
    (tag && String(index) !== tag.groups?.index)
  ) {
    return chooseTrend;
  }
  const rows = trendGroups(evidence, scope).flatMap((group) => group.rows);
  const entry = rows.find((row) => row.index === index);
  if (!entry) {
    return chooseTrend;
  }
  const { symbol, market, type } = entry.line;
  if (
    [symbol, market].some(
      (s) => textField(evidence.data, s) === "含敏感信息，已隐藏"
    )
  ) {
    return unknown;
  }
  const instrument = (["stock", "fund"] as const).find((value) =>
    itemMatches(type, value)
  );
  if (!instrument) {
    return "暂时无法识别该品种类型，请先核对原账本。";
  }
  return {
    ...scope,
    account: entry.account,
    instrument,
    symbol,
    offset: 0,
    trend: { periods: scope.trend.periods, market, choices: [], filters: [] },
  };
}
