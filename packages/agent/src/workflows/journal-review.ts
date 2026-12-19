import type {
  ChatResponse,
  ReviewScope,
  TradeEntry,
  TradeJournal,
} from "@milo/contracts";
import {
  attributeTrades,
  formatSingleTrade,
  formatTradeReport,
  replayTrades,
} from "@milo/domain";
import { journalCharts } from "./review-charts.js";
import { reviewPeriod } from "./review-period.js";

type Scope = Extract<ReviewScope, { kind: "journal" }>;
const reference = /#(?<id>[A-Za-z0-9._-]{1,40})(?![A-Za-z0-9._-])/u;
const lastTrade =
  /(?:最近|最后|上次|最新|刚刚|上回)(?:的)?(?:一笔|那笔)?(?:的)?(?<side>买入|卖出|交易|买的|卖的|成交)|最后一笔|最近一笔/u;
const hold = /没卖|不卖|卖早|一直持有|卖飞|持有对照/u;
const cost = /成本|怎么算|如何计算/u;
const note = /备注|当时怎么想|当时怎么写/u;
const timeLabel = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "short",
  timeStyle: "medium",
  timeZone: "Asia/Shanghai",
});
function tradeFocus(text: string) {
  if (hold.test(text)) {
    return "hold";
  }
  if (cost.test(text)) {
    return "cost";
  }
  return note.test(text) ? "note" : undefined;
}
const sameTrade =
  /这笔|那笔|刚才|该笔|手续费|备注|成本怎么算|卖早|卖飞|如果没卖|如果不卖/u;
const previousTrade = /上一?笔|前一笔/u;
const related =
  /当时怎么想|一直持有|怎么算|怎么来的|那一笔|这次卖|这次买|成本呢|如果没卖|持有对照/u;
const singleTrade = /单笔|哪一笔|一笔交易|第[一二三四五六七八九十\d]+笔/u;
const whole = /全部流水|所有流水|整个组合|全部交易|完整复盘|重新复盘/u;
const extreme =
  /最(?:赚|亏)|(?:盈利|亏损|赚|亏).{0,3}最(?:大|多)|哪笔.*(?:赚|亏)/u;
const behavior = /得失|交易表现|习惯|操作|胜率|复盘总结|买卖|频繁/u;
const compareSecurities =
  /哪(?:一)?(?:只|支|个标的|个品种)|各(?:只|支|标的|品种)|按(?:股票|证券|标的)/u;
const calendar = /日历|每日|按日|每天|哪天/u;
const trades =
  /明细|列表|列出|流水号|交易记录|开仓|清仓|加仓|减仓|交易流水|买了|卖了/u;
const attribution =
  /持仓变化|仓位变化|仓位怎么变|归因|赚|亏|收益|贡献|总结|组合|表现|分红|转入|转出|复盘/u;
const recentSide = /卖/u;
const buySide = /买/u;
const asciiToken = /[A-Za-z0-9_]/u;
const ticker = /[A-Z0-9_]+(?:[.:/_-][A-Z0-9_]+)*/giu;
const tickerContent = /[A-Z]|^\d{5,}$/iu;
const quarterCode = /^(?:\d{4})?Q[1-4]$/iu;
const plainIdentifier = /^[A-Z0-9_.:/-]+$/iu;
const only = /只看|单看|仅看|只分析/u;
const explicitAccount = /账户|账号|账本/u;
const generalAccount =
  /(?:^|我(?:的)?|所有|全部|各个?|每个|按|这个|该|查看|复盘|分析|统计|查询|所有的|全部的|看|[月日年周季](?:的)?)(?:账户|账号|账本)/u;
const inherited =
  /^(?:(?:刚才|上次|最近|最后|之前|前|上)?(?:的)?(?:这|那)?(?:一)?(?:笔|只|次)(?:交易|成交|买入|卖出)?[呢吧吗？?]*|(?:全部|所有)(?:账户|流水|交易|标的)?[呢吧吗？?]*|(?:上个?月|本月|今年|去年|今天|昨天|\d{4}[-年]\d{1,2}月?)(?:的)?(?:盈亏|收益|流水|交易|贡献|明细|复盘)?[呢吧吗？?]*)$/u;
// Dates and percentages are not tickers. Mask matching names first, so that
// a mixed label such as 沪深300ETF doesn't introduce an unknown Latin code.
export function hasUnknownTicker(q: string, known: readonly string[]) {
  let text = q.toUpperCase();
  const identifiers = new Set(
    known.map((value) => value.toUpperCase()).filter(Boolean)
  );
  for (const name of identifiers) {
    if (!plainIdentifier.test(name) && text.includes(name)) {
      text = text.replaceAll(name, " ");
    }
  }
  for (const [token] of text.matchAll(ticker)) {
    if (
      tickerContent.test(token) &&
      !quarterCode.test(token) &&
      !identifiers.has(token)
    ) {
      return true;
    }
  }
  return false;
}

function unmatchedScope(
  q: string,
  matchedAccount: boolean,
  matchedSymbol: boolean
) {
  if (!matchedAccount && explicitAccount.test(q) && !generalAccount.test(q)) {
    return true;
  }
  if (matchedAccount || matchedSymbol || !only.test(q)) {
    return false;
  }
  const target = q.split(only).at(-1)?.trim() ?? "";
  return !inherited.test(target);
}
function sideFilter(word: string) {
  if (recentSide.test(word)) {
    return "卖出";
  }
  return buySide.test(word) ? "买入" : null;
}
const unsafe = /[\p{Cf}\p{Cc}<>[\]*~|\\`]/gu;
const sanitize = (s: string) => s.replace(unsafe, " ");
const missing =
  "尚未导入交易流水。打开 Milo 首页的「交易流水」，选择 CSV 或填入示例，核对后确认导入。只读持仓快照不包含历史成交。";
export function mentions(text: string, value: string) {
  if (!value) {
    return false;
  }
  const input = text.toUpperCase();
  const token = value.toUpperCase();
  let index = input.indexOf(token);
  while (index >= 0) {
    const before = input[index - 1] ?? "";
    const after = input[index + token.length] ?? "";
    if (
      !(
        (asciiToken.test(token[0] ?? "") && asciiToken.test(before)) ||
        (asciiToken.test(token.at(-1) ?? "") && asciiToken.test(after))
      )
    ) {
      return true;
    }
    index = input.indexOf(token, index + 1);
  }
  return false;
}

function viewOf(question: string, fallback: Scope["view"]): Scope["view"] {
  if (calendar.test(question)) {
    return "calendar";
  }
  if (compareSecurities.test(question)) {
    return "summary";
  }
  if (behavior.test(question) || extreme.test(question)) {
    return "behavior";
  }
  if (trades.test(question)) {
    return "trades";
  }
  return attribution.test(question) ? "summary" : fallback;
}

function selectFilters(entries: TradeEntry[], q: string, prior?: Scope) {
  const accounts = new Set<string>();
  const symbols = new Set<string>();
  for (const row of entries) {
    if (mentions(q, row.account)) {
      accounts.add(row.account);
    }
    if (row.symbol && (mentions(q, row.symbol) || mentions(q, row.name))) {
      symbols.add(row.symbol);
    }
  }
  if (accounts.size > 1 || symbols.size > 1) {
    return "匹配到多个账户或证券，请每次给出一个完整账户名或证券代码。";
  }
  const known = entries.flatMap((row) => [row.account, row.name, row.symbol]);
  if (
    hasUnknownTicker(q, known) ||
    unmatchedScope(q, accounts.size > 0, symbols.size > 0)
  ) {
    return "请核对流水中的账户名或完整代码，未找到唯一匹配项。";
  }
  const account =
    Array.from(accounts)[0] ??
    (q.includes("所有账户") || q.includes("全部账户")
      ? undefined
      : prior?.account);
  const symbol =
    Array.from(symbols)[0] ??
    (q.includes("所有标的") ||
    q.includes("全部标的") ||
    compareSecurities.test(q)
      ? undefined
      : prior?.symbol);
  return { ...(account ? { account } : {}), ...(symbol ? { symbol } : {}) };
}

function chooseTrade(
  q: string,
  entries: TradeEntry[],
  scope: Scope,
  prior?: Scope
) {
  if (extreme.test(q)) {
    return null;
  }
  // The anchor may be a dividend, a mark or a transfer. Locate it before
  // removing non-trades to preserve the recorded order of same-day events.
  const anchor =
    previousTrade.test(q) && prior?.tradeId
      ? entries.findIndex((row) => row.id === prior.tradeId)
      : -1;
  const selected = entries.filter(
    (row, index) =>
      (anchor < 0 || index < anchor) &&
      row.date >= scope.start &&
      row.date <= scope.end &&
      (!scope.account || scope.account === row.account) &&
      (!scope.symbol || scope.symbol === row.symbol) &&
      (row.side === "买入" || row.side === "卖出")
  );
  if (previousTrade.test(q)) {
    const side = sideFilter(q);
    return {
      id: selected.filter((row) => !side || row.side === side).at(-1)?.id,
    };
  }
  const latest = lastTrade.exec(q);
  if (latest) {
    const word = latest[1] ?? "";
    const side = sideFilter(word);
    return {
      id: selected.filter((row) => !side || row.side === side).at(-1)?.id,
    };
  }
  const refersToTrade = sameTrade.test(q) || related.test(q) || hold.test(q);
  if (
    refersToTrade &&
    prior?.tradeId &&
    entries.some(
      (row) =>
        row.id === prior.tradeId &&
        (!scope.account || scope.account === row.account) &&
        (!scope.symbol || scope.symbol === row.symbol) &&
        row.date >= scope.start &&
        row.date <= scope.end
    )
  ) {
    return { id: prior.tradeId };
  }
  if (refersToTrade || singleTrade.test(q)) {
    if (selected.length === 1) {
      return { id: selected[0]?.id };
    }
    return { choices: selected };
  }
  return null;
}

export function reviewJournal(
  journal: TradeJournal,
  q: string,
  today: string,
  prior?: Scope,
  intent: Scope["view"] = "summary"
): ChatResponse {
  const { entries, revision } = journal;
  const [first] = entries;
  const last = entries.at(-1);
  if (!(revision && first && last)) {
    return { text: missing };
  }
  const requested = reference.exec(q)?.groups?.id;
  if (q.includes("#") && (!requested || q.split("#").length > 2)) {
    return { text: "请每次给出一个有效的流水号，例如「复盘 #T06」。" };
  }
  const reset = whole.test(q) || Boolean(requested);
  if (!reset && prior && revision !== prior.revision) {
    return {
      text: "本机流水已更换，之前的交易编号和筛选范围可能已变。请重新指定流水号，或发送「重新复盘」。",
    };
  }
  const previous = reset ? undefined : prior;
  const question = q.replace(reference, "这笔");
  const period = reviewPeriod(question, today);
  if (typeof period === "string") {
    return { text: period, review: previous };
  }
  const filters = selectFilters(entries, question, previous);
  if (typeof filters === "string") {
    return { text: filters, review: previous };
  }
  const priorView = previous?.view ?? "summary";
  const scope: Scope = {
    kind: "journal",
    revision,
    start: period?.start ?? previous?.start ?? first.date,
    end: period?.end ?? previous?.end ?? last.date,
    ...filters,
    view: viewOf(q, intent === "summary" ? priorView : intent),
  };
  if (scope.end < first.date || scope.start > last.date) {
    return {
      text: `指定期间 ${scope.start} 至 ${scope.end} 在当前流水范围外。现有记录从 ${first.date} 到 ${last.date}，可改用文件内的日期。`,
      review: previous,
    };
  }
  const time = journal.importedAt
    ? timeLabel.format(new Date(journal.importedAt))
    : "未知";
  const source = `本机流水 · ${entries.length} 条 · ${first.date} 至 ${last.date} · 北京时间 ${time} 导入`;
  return renderJournal(
    entries,
    scope,
    q,
    previous,
    requested,
    source,
    first.date,
    last.date
  );
}

function renderJournal(
  entries: TradeEntry[],
  scope: Scope,
  q: string,
  previous: Scope | undefined,
  requested: string | undefined,
  source: string,
  firstDate: string,
  lastDate: string
): ChatResponse {
  const choice = requested
    ? { id: requested }
    : chooseTrade(q, entries, scope, previous);
  if (choice && "choices" in choice && choice.choices.length) {
    const options = choice.choices
      .slice(-6)
      .map(
        (row) =>
          `- #${row.id}　${row.date}　${sanitize(row.account)}　${row.symbol}　${row.side} ${row.quantity}`
      );
    return {
      review: scope,
      text: [
        `范围内有 ${choice.choices.length} 笔成交。请用流水号指定一笔，例如「复盘 #${choice.choices.at(-1)?.id}」。最近的成交如下。`,
        ...options,
        source,
      ].join("\n\n"),
    };
  }
  if (choice) {
    const matches = entries.filter(
      (entry) => entry.id.toUpperCase() === choice.id?.toUpperCase()
    );
    const row =
      matches.find((entry) => entry.id === choice.id) ??
      (matches.length === 1 ? matches[0] : undefined);
    if (
      !row ||
      row.date < scope.start ||
      row.date > scope.end ||
      (scope.account && scope.account !== row.account) ||
      (scope.symbol && scope.symbol !== row.symbol)
    ) {
      return {
        review: scope,
        text: `没有找到匹配的交易。请在「交易流水」核对编号和筛选范围。\n\n${source}`,
      };
    }
    return {
      review: {
        ...scope,
        account: row.account,
        ...(row.symbol ? { symbol: row.symbol } : {}),
        tradeId: row.id,
      },
      text: `${formatSingleTrade(replayTrades(entries), row.id, tradeFocus(q))}\n\n${source}`,
    };
  }
  const effects = replayTrades(entries);
  const books = attributeTrades(effects, scope);
  const range = [
    scope.account ? `账户 ${sanitize(scope.account)}` : "全部账户",
    scope.symbol ?? "全部标的",
  ].join(" · ");
  const coverage =
    scope.start < firstDate || scope.end > lastDate
      ? "所选期间超出文件范围，仅能核对现有记录。\n\n"
      : "";
  return {
    review: scope,
    charts: scope.view === "summary" ? journalCharts(books) : undefined,
    text: `${range}\n\n${coverage}${formatTradeReport(effects, scope, scope.view, books)}\n\n${source}`,
  };
}
