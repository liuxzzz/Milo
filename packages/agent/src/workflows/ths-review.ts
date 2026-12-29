import type {
  ChatResponse,
  ReviewScope,
  StoredThsMonth,
  ThsHistoryAccount,
} from "@milo/contracts";
import { timelinePageSize as pageSize } from "@milo/contracts";
import { mentions } from "./journal-review.js";
import { reviewPeriod } from "./review-period.js";

import {
  contributionDirection,
  contributionQuestion,
  itemMatches,
  positionInstrumentKey,
  renderContribution,
  stripContributionWords,
} from "./ths-contribution.js";
import {
  backToTimeline,
  monthlyTimeline,
  previousPage,
} from "./ths-timeline.js";
import {
  renderTradeDay,
  resolveTradeDetail,
  textField,
  tradePosition,
} from "./ths-trade-detail.js";

type Scope = Extract<ReviewScope, { kind: "ths" }>;
type View = Scope["view"];
type Security = Pick<
  ThsHistoryAccount["transactions"][number],
  "name" | "symbol"
>;
interface Line {
  date: string;
  ref?: string;
  render: () => string;
}

const titles = {
  summary: "账户盈亏",
  trades: "交易流水",
  cash: "资金变动",
  cleared: "清仓记录",
  calendar: "每日盈亏",
};
const guide =
  "可按日期查仓位变化、持仓成本和收益归因，也可查所选月的账户盈亏、交易流水、单笔详情、资金变动、清仓复盘和每日盈亏。";
export const nextPage =
  /^(?:请|继续|再看)?(?:下一页|下页|继续翻页)[呢吧。？！!?]*$/u;
const allAccounts = /全部账户|所有账户|各账户|每个账户|所有账号|全部账号/u;
const acrossAccounts = /(?:全部|所有)账[户号]/u;
const allSymbols = /全部标的|所有标的|所有证券|全部证券|全部流水/u;
const follows =
  /呢|刚才|只看|再看|继续|这只|那只|它|该证券|这个账户|那个账户|该账户/u;
const accountOnly = /^(?:只看|再看|单看|仅看|查看|[请看的呢吧，。？！!?\s])*$/u;
const accountReference = /这个账户|那个账户|该账户/u;
const symbolReference = /这只|那只|它/u;
const accountIndex =
  /(?:账户|账号)\s*(?<after>(?:(?!一共)[0-9一二两三四五六七八九十])+)|第\s*(?<before>[0-9一二两三四五六七八九十]+)\s*个?(?:账户|账号)/gu;
const unsupported =
  /收益率|回撤|年化|成本|胜率|仓位|持仓|实时|备注|这笔|那笔|第.{1,3}笔|推荐|买入|卖出|申购|赎回|加仓|减仓|合计|总共|最少|最小/u;
const amountPrefix =
  /(?:一共|总共|累计|总)(?=净?[赚亏]了?多少|收益|盈亏|损益)|净(?=赚|亏|盈亏|收益)/gu;
const refToken = /#\d+-\d+/gu;
const codeToken = /^(?:#\d+-\d+|\d{4}-\d{2})$/u;
const protectedParts = /(?<token>#\d+-\d+|\d{4}-\d{2})/gu;
const incomeView = /归因|贡献|拖累|获利|赔/u;
const investmentType = /股票|个股/u;
const bothTypes = /股票.*基金|基金.*股票/u;
const accountKind = /(?:股票|基金)(?:账户|账号)/gu;
const moreSymbols =
  /哪些|哪几只|哪一?[只支]|各(?:个)?品种|按(?:证券|品种|股票)/u;
const otherScope = /最多|最大|哪只|归因|贡献/u;
const views = new Map<View, RegExp>([
  ["calendar", /日历|每日|每天|逐日|按日|日盈亏|日收益|净值/gu],
  ["cleared", /清仓|平仓/gu],
  [
    "cash",
    /资金|现金|出入金|出金|入金|转入|转出|入账|分红|期初|期末|资产变动/gu,
  ],
  ["trades", /交易|成交|流水|买卖|手续费/gu],
  ["summary", /盈亏|收益|赚|亏|盈利|损益|复盘|月报|概况|总览|总结|表现/gu],
]);
const extraLabel = /[\p{L}\p{N}]/u;
const lookupVerb = /^\s*[看查]\s*$/u;
const unknownTarget = /[A-Z0-9]|\p{Script=Han}{2,}/iu;
const topics =
  /同花顺|投资账本|投资|账户|账号|证券|代码|股票|个股|基金|标的|资产|变动|变化|记录|明细|统计|数据|历史|金额|实际|总体/gu;
const requests =
  /只看|单看|仅看|查看|看看|查询|查下|列出|显示|分析|所有|全部|每个|各个|这只|那只|这个|哪个|刚才|继续|再看|一下|多少|怎么|如何|情况|它|哪些|什么|帮我|请问|还是|发生|哪几笔|[请想问有了的呢吗啊我]/gu;
const dates =
  /(?:\d{4}[-年/])?\d{1,2}月(?:\d{1,2}[日号]?)?|\d{4}[-/]\d{2}(?:[-/]\d{2})?|本月|上个?月|这个?月|今年|去年/gu;
const relativeMonth =
  /所选月份?|选中月份?|当月|该月|月报|月度|逐日|日盈亏|日收益|交易日/gu;
const sourceTime =
  /^\d{4}[-/]?\d{2}[-/]?\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/u;
const outsidePeriod = (account: ThsHistoryAccount) =>
  `${account.kind === "stock" ? "股票账户" : "基金"}净值日期超出所选月份，未采用该盈亏`;
const time = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "Asia/Shanghai",
});

function viewOf(text: string): View | undefined {
  for (const [view, words] of views) {
    if (text.search(words) !== -1) {
      return view;
    }
  }
  return undefined;
}

// Fail closed when a name/code remains after the known scope was removed.
function unknownFilter(text: string, view: View, symbol?: string) {
  let rest = (view === "contribution" ? stripContributionWords(text) : text)
    .replace(relativeMonth, " ")
    .replace(dates, " ")
    .replace(topics, " ")
    .replace(requests, " ");
  for (const words of views.values()) {
    rest = rest.replace(words, " ");
  }
  if (symbol && lookupVerb.test(rest)) {
    return false;
  }
  return (view === "contribution" || symbol ? extraLabel : unknownTarget).test(
    rest
  );
}

function accountNumber(value: string) {
  const digits = "零一二三四五六七八九十";
  if (value.length === 1 && digits.includes(value)) {
    return digits.indexOf(value);
  }
  return Number(value.replace("两", "2"));
}

function securityLabels(accounts: ThsHistoryAccount[], extra: Security[]) {
  const labels = new Map<string, Set<string | null>>();
  function add(rows: Security[]) {
    for (const row of rows) {
      for (const name of [row.symbol, row.name]) {
        if (!name) {
          continue;
        }
        const word = name.toUpperCase();
        const targets = labels.get(word) ?? new Set<string | null>();
        targets.add(row.symbol);
        labels.set(word, targets);
      }
    }
  }
  for (const account of accounts) {
    add(account.transactions);
    add(account.cleared ?? []);
    add(account.attribution?.items ?? []);
  }
  add(extra);
  return labels;
}
export function securityIn(
  q: string,
  accounts: ThsHistoryAccount[],
  extra: Security[] = []
) {
  const labels = securityLabels(accounts, extra);
  const chunks = q.toUpperCase().split(protectedParts);
  const symbols = new Set<string | null>();
  for (const word of [...labels.keys()].sort((a, b) => b.length - a.length)) {
    for (const [index, part] of chunks.entries()) {
      if (codeToken.test(part) || !mentions(part, word)) {
        continue;
      }
      for (const symbol of labels.get(word) ?? []) {
        symbols.add(symbol);
      }
      chunks[index] = part.replaceAll(word, " ");
    }
  }
  const [symbol] = symbols;
  return {
    text: chunks.join(""),
    symbol,
    ambiguous: symbols.size > 1 || symbol === null,
  };
}

export function symbolIssue(
  accounts: ThsHistoryAccount[],
  symbol: string,
  instrument?: Scope["instrument"],
  options?: { position: boolean }
): string | undefined {
  const matches = (row: Security) => row.symbol === symbol;
  const selected = accounts.filter(
    (account) =>
      account.transactions.some(matches) ||
      account.cleared?.some(matches) ||
      account.attribution?.items.some(matches)
  );
  if (new Set(selected.map((account) => account.kind)).size > 1) {
    return "股票和基金有相同代码，请再指定一个账户序号。";
  }
  const instruments = new Set(
    selected.flatMap(
      (a) =>
        a.attribution?.items
          .filter((r) => matches(r) && itemMatches(r.type, instrument))
          .map((r) =>
            options?.position
              ? positionInstrumentKey(r)
              : JSON.stringify([r.market, r.type])
          ) ?? []
    )
  );
  if (instruments.size > 1) {
    return "相同代码对应多个市场或品种类型，无法唯一定位。请查看分账户的收益归因明细。";
  }
}

function checkMonth(text: string, data: StoredThsMonth, today: string) {
  const period = reviewPeriod(text.replace(relativeMonth, ""), today);
  if (!period) {
    return true;
  }
  if (typeof period === "string" || period.start !== `${data.month}-01`) {
    return false;
  }
  const end = new Date(period.start);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  return (
    period.end === data.through || period.end === end.toISOString().slice(0, 10)
  );
}

export function readAccount(
  question: string,
  data: { accounts: readonly unknown[] },
  period = "本月"
) {
  return accountInQuestion(question, data.accounts.length, period);
}

export function accountInQuestion(
  question: string,
  count: number,
  period: string
) {
  const numbers: number[] = [];
  const input = question.replace(
    accountIndex,
    (_, a: string | undefined, b: string, offset: number) => {
      numbers.push(accountNumber(a ?? b));
      const before = question.slice(0, offset);
      return before.endsWith("股票") || before.endsWith("基金") ? "账户 " : " ";
    }
  );
  const [explicit] = numbers;
  if (
    numbers.length > 1 ||
    (numbers.length && !(explicit && explicit <= count))
  ) {
    return `请指定一个有效账户序号，${period}共有 ${count} 个账户。`;
  }
  return { explicit, input };
}

function scopeIssue(
  text: string,
  data: StoredThsMonth,
  today: string,
  scope: Scope
): string | undefined {
  if (!scope.account && accountReference.test(text)) {
    return "请先指定账户序号。";
  }
  if (!scope.symbol && symbolReference.test(text)) {
    return "请先指定证券全名或完整代码。";
  }
  if (!checkMonth(text.replace(refToken, " "), data, today)) {
    return `这项查询按月提供，当前选择 ${data.month}。查看其他月份请先切换月份。跨月查盈亏可问「上周收益归因」。`;
  }
  if (
    bothTypes.test(
      scope.view === "contribution" ? text.replace(accountKind, " ") : text
    )
  ) {
    return "请一次选择一种账户类型，或使用「全部账户」。";
  }
  if (
    scope.account &&
    scope.asset &&
    data.accounts[scope.account - 1]?.kind !== scope.asset
  ) {
    return "账户序号与账户类型不符，请核对后重试。";
  }
}

function accountMatches(
  scope: Scope,
  account: ThsHistoryAccount,
  index: number
) {
  return (
    (!scope.account || scope.account === index + 1) &&
    (!scope.asset || account.kind === scope.asset)
  );
}
const unknownSecurity =
  "未能唯一定位证券，请核对账户序号、证券全名或完整代码。";

function assetType(text: string): Scope["asset"] {
  if (text.includes("基金")) {
    return "fund";
  }
  return investmentType.test(text) ? "stock" : undefined;
}

export function inheritsPeriod(text: string, prior?: Scope) {
  return (
    !allAccounts.test(text) &&
    (prior?.view === "cash" ||
      follows.test(text) ||
      !(viewOf(text) || incomeView.test(text)))
  );
}

type SelectionMode = "month" | "closing" | "period";
function isContribution(
  mode: SelectionMode,
  lookup: ReturnType<typeof securityIn>,
  prior?: Scope
) {
  if (mode !== "month") {
    return mode === "period";
  }
  const view = resolveView(lookup.text, lookup.symbol ?? undefined, prior);
  return (view ?? prior?.view) === "contribution";
}

function resolveFilters(
  lookup: ReturnType<typeof securityIn>,
  explicit: number | undefined,
  prior: Scope | undefined,
  mode: SelectionMode
) {
  const { text } = lookup;
  const contribution = isContribution(mode, lookup, prior);
  const asset = assetType(
    contribution ? (text.match(accountKind)?.join(" ") ?? "") : text
  );
  const requestedType = contribution
    ? assetType(text.replace(accountKind, " "))
    : undefined;
  // A fee or trade keyword in “第一笔的手续费” describes the row,
  // even though it would otherwise start a fresh monthly view.
  const inherit =
    !text.includes("#") &&
    (mode === "closing" ||
      (mode === "month" && prior?.view === "trades" && tradePosition(text)) ||
      inheritsPeriod(text, mode === "period" ? prior : undefined));
  const previous = inherit && !allAccounts.test(text) ? prior : undefined;
  const account =
    explicit ??
    (asset && !accountReference.test(text) && !symbolReference.test(text)
      ? undefined
      : previous?.account);
  const kind = asset ?? (explicit ? undefined : previous?.asset);
  const instrument = contribution
    ? (requestedType ??
      (asset || allSymbols.test(text) || lookup.symbol
        ? undefined
        : previous?.instrument))
    : undefined;
  return { asset, requestedType, account, kind, instrument, previous };
}

function resolveSelection(
  data: StoredThsMonth,
  input: string,
  explicit: number | undefined,
  prior?: Scope,
  mode: SelectionMode = "month"
) {
  // Recognize full labels before interpreting words inside them. The
  // selected accounts must then resolve those same labels unambiguously.
  const lookup = securityIn(input, data.accounts);
  const { text } = lookup;
  const { asset, requestedType, account, kind, instrument, previous } =
    resolveFilters(lookup, explicit, prior, mode);
  const available = data.accounts.filter(
    (book, i) =>
      (!account || account === i + 1) && (!kind || book.kind === kind)
  );
  const found =
    available.length === data.accounts.length
      ? lookup
      : securityIn(input, available);
  const resetSymbol =
    allSymbols.test(text) ||
    moreSymbols.test(text) ||
    Boolean((asset || requestedType) && !symbolReference.test(text));
  const symbol = found.symbol ?? (resetSymbol ? undefined : previous?.symbol);
  const issue =
    found.ambiguous || lookup.text !== found.text ? unknownSecurity : undefined;
  return {
    issue,
    available,
    account,
    symbol,
    asset: kind,
    instrument,
    text: found.text,
    target:
      found.symbol ||
      explicit ||
      asset ||
      requestedType ||
      allAccounts.test(text) ||
      allSymbols.test(text),
  };
}

function resolveView(text: string, symbol: string | undefined, prior?: Scope) {
  const requested = viewOf(text);
  if (requested && requested !== "summary") {
    return requested;
  }
  if (contributionQuestion(text, symbol, prior)) {
    return "contribution";
  }
  return requested;
}

// Resolve names before removing intent words, so a name containing a
// financial term cannot accidentally lose its filter.
export function closingSelection(
  data: StoredThsMonth,
  question: string,
  prior: Scope | undefined,
  today: string
) {
  const parsed = readAccount(question, data);
  if (typeof parsed === "string") {
    return parsed;
  }
  const selected = resolveSelection(
    data,
    parsed.input,
    parsed.explicit,
    prior,
    "closing"
  );
  const { text, account, symbol, asset, available } = selected;
  const scope: Scope = {
    kind: "ths",
    month: data.month,
    revision: data.revision,
    view: "cleared",
    account,
    symbol,
    asset,
  };
  const issue =
    selected.issue ??
    scopeIssue(text, data, today, scope) ??
    (symbol && symbolIssue(available, symbol));
  if (issue) {
    return issue;
  }
  return { scope, text: text.replace(relativeMonth, " ").replace(dates, " ") };
}

// The time expression is already resolved. Reuse the same account numbers,
// security disambiguation and filter checks as the monthly report.
export function periodSelection(
  data: StoredThsMonth,
  text: string,
  prior: Scope | undefined,
  today: string
): Scope | string {
  const parsed = readAccount(text, data);
  if (typeof parsed === "string") {
    return parsed;
  }
  const selected = resolveSelection(
    data,
    parsed.input,
    parsed.explicit,
    prior,
    "period"
  );
  const { account, symbol, asset, available } = selected;
  const scope: Scope = {
    kind: "ths",
    month: data.month,
    revision: data.revision,
    view: "contribution",
    account,
    symbol,
    asset,
    instrument: selected.instrument,
  };
  const issue =
    selected.issue ??
    scopeIssue(selected.text, data, today, scope) ??
    (symbol && symbolIssue(available, symbol, scope.instrument));
  if (issue) {
    return issue;
  }
  // Strip amount qualifiers only after matching full security names. Keep
  // 净赚 and 净亏 intact for direction selection so both signs are included.
  const request = selected.text.replace(amountPrefix, " ");
  const view = viewOf(request);
  if (unsupported.test(request) || (view && view !== "summary")) {
    return "区间归因支持查询账户与品种盈亏，暂不能核实这项指标。";
  }
  if (unknownFilter(request, "contribution")) {
    return unknownSecurity;
  }
  scope.direction = contributionDirection(
    selected.text,
    Boolean(symbol),
    prior
  );
  return scope;
}

// A filter-only follow-up narrows the displayed ties. An explicit
// request for a month or a new list starts a fresh query.
function candidateDay(text: string, requested?: View, prior?: Scope) {
  if (
    requested ||
    text.search(relativeMonth) !== -1 ||
    text.search(dates) !== -1
  ) {
    return;
  }
  return prior?.tradeDay ?? prior?.timelineOrigin?.tradeDay;
}

function chooseScope(
  data: StoredThsMonth,
  question: string,
  prior: Scope | undefined,
  today: string
): Scope | string | ChatResponse {
  const parsed = readAccount(question, data);
  if (typeof parsed === "string") {
    return parsed;
  }
  const selected = resolveSelection(data, parsed.input, parsed.explicit, prior);
  if (selected.issue) {
    return selected.issue;
  }
  const { account, symbol, asset, text, available, target } = selected;
  const requested = resolveView(text, symbol, prior);
  const view = requested ?? prior?.view ?? (symbol ? "trades" : "summary");
  const scope: Scope = {
    kind: "ths",
    month: data.month,
    revision: data.revision,
    view,
    instrument: selected.instrument,
    account,
    symbol,
    asset,
  };
  const issue =
    scopeIssue(text, data, today, scope) ??
    (symbol && symbolIssue(available, symbol, scope.instrument));
  if (issue) {
    return issue;
  }
  const detailText =
    !account && tradePosition(text) === "date"
      ? text.replace(acrossAccounts, " ")
      : text;
  const detail = resolveTradeDetail(data, detailText, prior, {
    account,
    symbol,
    asset,
  });
  if (detail) {
    return detail;
  }
  if (
    unsupported.test(text) ||
    (view !== "contribution" && otherScope.test(text))
  ) {
    return `当前月报无法核实这项请求。${guide}`;
  }
  if (unknownFilter(text, view, symbol)) {
    return unknownSecurity;
  }
  if (!(requested || target)) {
    return guide;
  }
  if (
    symbol &&
    view !== "trades" &&
    view !== "cleared" &&
    view !== "contribution"
  ) {
    return "指定证券可查期间盈亏贡献、交易流水或清仓记录。资金和每日盈亏只提供账户汇总。";
  }
  if (view === "contribution") {
    scope.direction = contributionDirection(text, Boolean(symbol), prior);
  }
  if (view === "trades") {
    scope.tradeDay = candidateDay(text, requested, prior);
  }
  return scope;
}

// Render upstream labels as inline code. Account names, IDs and free-text
// notes must stay out of the answer, including when a question cannot be resolved.
function security(data: StoredThsMonth, row: Security) {
  return [row.name, row.symbol]
    .map((part) => (part ? textField(data, part) : ""))
    .join(" ")
    .trim();
}
const amount = (value: string | null) => value ?? "未提供";

function accountLine(account: ThsHistoryAccount, view: "summary" | "cash") {
  if (view === "summary") {
    const profit = account.profitUnavailable
      ? outsidePeriod(account)
      : `盈亏 ${amount(account.profit)}`;
    return `${profit}，流水 ${account.transactions.length} 条`;
  }
  const c = account.cash;
  if (!c) {
    return "未提供资金变动汇总";
  }
  return `期初资产 ${amount(c.startAsset)}，期末资产 ${amount(c.endAsset)}，转入 ${amount(c.moneyIn)}，转出 ${amount(c.moneyOut)}，分红 ${amount(c.bonus)}，盈亏 ${amount(c.profit)}`;
}

function records(
  data: StoredThsMonth,
  account: ThsHistoryAccount,
  scope: Scope,
  index: number
): Line[] {
  const matches = (row: Security) =>
    !scope.symbol || scope.symbol === row.symbol;
  switch (scope.view) {
    case "trades":
      return account.transactions.flatMap((r, i) =>
        matches(r)
          ? [
              {
                ref: `#${index + 1}-${i + 1}`,
                date: r.date,
                render: () =>
                  `${textField(data, r.operation)} ${security(data, r)} 数量 ${amount(r.quantity)}，单价 ${amount(r.price)}，金额 ${amount(r.amount)}，费用 ${amount(r.fee)}`,
              },
            ]
          : []
      );
    case "cleared":
      return (account.cleared ?? []).flatMap((r, i) =>
        matches(r)
          ? [
              {
                ref: `C${index + 1}-${i + 1}`,
                date: r.closeDate,
                render: () =>
                  `${security(data, r)} 清仓，建仓日 ${r.openDate}，买入均价 ${amount(r.buyPrice)}，卖出均价 ${amount(r.sellPrice)}，费用 ${amount(r.fee)}，盈亏 ${amount(r.profit)}${r.cycleCount && r.cycleCount > 1 ? `（汇总 ${r.cycleCount} 次）` : ""}`,
              },
            ]
          : []
      );
    case "calendar":
      if (account.profitUnavailable) {
        return [{ date: "", render: () => outsidePeriod(account) }];
      }
      return account.daily.map((r) => ({
        date: r.date,
        render: () =>
          `盈亏 ${amount(r.profit)}，总资产 ${amount(r.asset)}，净资产 ${amount(r.netAsset)}，净值指数 ${amount(r.netValue)}`,
      }));
    case "contribution":
    case "comparison":
    case "curve":
    case "trend":
    case "positions":
      return [];
    default: {
      const { view } = scope;
      return [{ date: "", render: () => accountLine(account, view) }];
    }
  }
}

const notes = {
  trades:
    "可回复本页编号查看单笔详情。基金按确认日记录。流水金额不能直接作为收益。",
  cleared:
    "回复本页 C 编号可从建仓复盘到清仓。盈亏覆盖整段持有期。基金未提供清仓记录。",
  cash: "转入、转出与投资盈亏分列。",
  summary: "按账户列示，币种不明时不合并。",
  calendar: "仅列有记录的日期，缺失数据不按零计算。",
};

export function renderThsList(
  data: StoredThsMonth,
  scope: Scope,
  prior?: Scope
): ChatResponse {
  if (
    scope.view === "positions" ||
    scope.view === "comparison" ||
    scope.view === "curve" ||
    scope.view === "trend"
  ) {
    return { text: guide };
  }
  if (scope.view === "contribution") {
    return renderContribution(data, scope, prior);
  }
  if (scope.view === "trades" && (scope.offset ?? 0) % pageSize) {
    return { text: "交易页码无效，请重新查询交易时间线。" };
  }
  if (scope.tradeDay) {
    return renderTradeDay(data, { ...scope, tradeDay: scope.tradeDay }, prior);
  }
  const lines = data.accounts
    .flatMap((acct, i) => {
      if (!accountMatches(scope, acct, i)) {
        return [];
      }
      const kind = acct.kind === "stock" ? "股票" : "基金";
      const currency = acct.currency
        ? textField(data, acct.currency)
        : "币种未知";
      const asOf =
        acct.sourceAsOf && sourceTime.test(acct.sourceAsOf)
          ? ` · 账本时点 ${acct.sourceAsOf}`
          : "";
      return records(data, acct, scope, i).map(
        ({ date, ref, render: format }) => ({
          date,
          ref,
          render: () =>
            `- ${ref ? `${ref} ` : ""}${date} 账户 ${i + 1}（${kind} · ${currency}${asOf}）${format()}`,
        })
      );
    })
    .sort((a, b) => b.date.localeCompare(a.date));
  const start = scope.offset ?? 0;
  if (start && start >= lines.length) {
    return { text: "已是最后一页。", review: prior };
  }
  const rows = lines.slice(start, start + pageSize);
  const end = start + rows.length;
  const accountType = scope.asset === "stock" ? "股票账户" : "基金账户";
  const category = scope.asset ? accountType : "全部账户";
  const title = [
    titles[scope.view],
    scope.account ? `账户 ${scope.account}` : category,
    scope.symbol && textField(data, scope.symbol),
  ]
    .filter(Boolean)
    .join(" · ");
  const paging =
    lines.length > pageSize
      ? `第 ${start + 1}–${end} 条，共 ${lines.length} 条。${end < lines.length ? "回复「下一页」继续。" : ""}`
      : "";
  const references = rows.flatMap((row) => (row.ref ? [row.ref] : []));
  const review = { ...scope };
  if (scope.view === "trades") {
    review.offset = start;
    review.choices = references;
  }
  if (scope.view === "cleared") {
    review.offset = start;
    review.clearChoices = references;
  }
  return {
    review,
    timeline: monthlyTimeline(data, review, lines.length),
    text: [
      title,
      rows.map((row) => row.render()).join("\n") || "在所选范围内未查到记录。",
      paging,
      notes[scope.view],
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}

export function monthSource(data: StoredThsMonth) {
  return `同花顺投资账本 · ${data.month}-01 至 ${data.through}（查询范围） · 本机同步于北京时间 ${time.format(new Date(data.importedAt))}，账本时点可能不同。`;
}

function listScope(prior: Scope): Scope {
  return prior.timelineOrigin
    ? {
        kind: "ths",
        view: "trades",
        month: prior.month,
        revision: prior.revision,
        ...prior.timelineOrigin,
      }
    : { ...prior, entry: undefined, saleSnapshotAt: undefined };
}

function questionScope(question: string, prior?: Scope) {
  const onPage = question.includes("#") || tradePosition(question) === "page";
  // Narrow the tied list by account without inheriting a symbol that
  // came only from opening an individual trade.
  const tiedFilter =
    prior?.timelineOrigin?.tradeDay &&
    question.search(accountIndex) !== -1 &&
    accountOnly.test(question.replace(accountIndex, " "));
  return prior && (onPage || tiedFilter) ? listScope(prior) : prior;
}

function withMonthlyDetail(
  data: StoredThsMonth,
  answer: ChatResponse,
  prior?: Scope
): ChatResponse {
  const selected = answer.review;
  if (
    prior?.view !== "trades" ||
    selected?.kind !== "ths" ||
    !selected.entry ||
    !selected.account ||
    answer.review === prior
  ) {
    return answer;
  }
  const page = listScope(prior);
  const { offset, account, symbol, asset, choices, tradeDay } = page;
  const ref = `#${selected.account}-${selected.entry}`;
  if (offset === undefined || !choices?.includes(ref)) {
    return answer;
  }
  // Rebuild from the pinned month. Never display data from an old chart.
  const { timeline } = renderThsList(data, page);
  if (
    !timeline ||
    timeline.items.length !== choices.length ||
    !timeline.items.every((r, i) => r.ref === choices[i])
  ) {
    return { text: "原流水列表已变化，请重新查询交易时间线。" };
  }
  return {
    ...answer,
    timeline: { ...timeline, selected: ref },
    review: {
      ...selected,
      timelineOrigin: { offset, account, symbol, asset, choices, tradeDay },
    },
  };
}

function navigateTimeline(
  data: StoredThsMonth,
  question: string,
  prior?: Scope
) {
  const back = backToTimeline.test(question);
  if (!(back || previousPage.test(question))) {
    return;
  }
  if (prior?.view !== "trades" || listScope(prior).offset === undefined) {
    return { text: "请先查看交易时间线，再按页或编号查询。", review: prior };
  }
  const page = listScope(prior);
  const offset = (page.offset ?? 0) - (back ? 0 : pageSize);
  if (offset < 0) {
    return { text: "已经是第一页。", review: prior };
  }
  return renderThsList(data, { ...page, offset }, prior);
}

export function reviewThsMonth(
  data: StoredThsMonth,
  question: string,
  prior: Scope | undefined,
  today: string
): ChatResponse {
  const source = monthSource(data);
  if (
    prior &&
    (prior.month !== data.month || prior.revision !== data.revision)
  ) {
    return {
      text: `月报已更新或月份已切换，请重新指定账户和问题。\n\n${source}`,
    };
  }
  const navigation = navigateTimeline(data, question, prior);
  if (navigation) {
    return { ...navigation, text: `${navigation.text}\n\n${source}` };
  }
  const next = nextPage.test(question.trim());
  if (next && !prior) {
    return { text: `请先查询要翻页的记录。\n\n${source}` };
  }
  if (next && prior?.choices && prior.offset === undefined && !prior.entry) {
    return {
      text: `请用候选编号查看单笔，或先查询交易流水再翻页。\n\n${source}`,
      review: prior,
    };
  }
  if (next && prior?.entry) {
    return {
      text: `这是单笔详情，请先查询交易流水再翻页。\n\n${source}`,
      review: prior,
    };
  }
  const selected =
    next && prior
      ? {
          ...prior,
          offset:
            (prior.offset ?? 0) +
            (prior.view === "contribution" ? 1 : pageSize),
        }
      : chooseScope(data, question, questionScope(question, prior), today);
  if (typeof selected === "string") {
    return { text: `${selected}\n\n${source}`, review: prior };
  }
  const answer =
    "text" in selected
      ? withMonthlyDetail(data, selected, prior)
      : renderThsList(data, selected, prior);
  return { ...answer, text: `${answer.text}\n\n${source}` };
}
