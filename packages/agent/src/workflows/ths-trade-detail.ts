import type {
  ChatResponse,
  ReviewScope,
  StoredThsMonth,
  ThsHistoryAccount,
} from "@milo/contracts";
import {
  matchesThsTradeOperation,
  thsTradeActions,
  timelinePageSize,
} from "@milo/contracts";
import { monthlyTimeline } from "./ths-timeline.js";
import { textField } from "./ths-trade-field.js";

export { textField } from "./ths-trade-field.js";

type Scope = Extract<ReviewScope, { kind: "ths" }>;
type Selection = Pick<Scope, "account" | "symbol" | "asset">;
type TradeDay = NonNullable<Scope["tradeDay"]>;
type Transaction = ThsHistoryAccount["transactions"][number];
interface Match {
  account: number;
  entry: number;
  row: Transaction;
}

const tag = /#(?<account>[1-9]\d*)-(?<entry>[1-9]\d*)/u;
const ordinal = /第\s*(?<position>\d+|[一二两三四五六七八九十])\s*[笔条]/u;
const recent =
  /(?:最近|最新|最后|最早)(?:的)?(?:一|1)[笔条]|上次(?=买入|卖出|申购|赎回)/u;
const single = /#|第.{1,6}[笔条]|[那这该]一?[笔条]|单笔|当时|备注|刚才那笔/u;
const follow =
  /^(?:费用|手续费|成本|赚|亏|盈亏|金额|数量|单价|成交价|收益|利润|多少股|余量|还剩|剩余)(?:呢|了|是|多少|钱|元|股|吗|啊|[？?])*$/u;
const shortQuestion =
  /^(?:卖出(?:后|的)?)?(?:实际|到底)?(?:我?[赚亏]|盈利|亏损|净赚|是赚是亏|已实现盈亏|已实现收益|净盈亏|盈亏|收益|利润|净额|(?:费用|手续费)(?:和|及)?(?:分摊)?成本|分摊成本|成本|余量|还剩|剩余)(?:了|是)?(?:多少(?:钱|元|股)?|几股)?[呢吗？?。！!]*$/u;

export function tradePosition(text: string) {
  if (ordinal.test(text)) {
    return text.includes("列表") || text.includes("本页") ? "page" : "date";
  }
  return recent.test(text) ? "date" : undefined;
}

// Only a selected trade or replay step owns an implicit single-fill question.
// Never strip a new date, account, symbol or tag to make it fit the old row.
export function tradeFollowUp(q: string, prior?: Scope) {
  const page = prior?.windowRows;
  const selected = page?.replay
    ? page.replay.step
    : page?.kind === "trades" && page.selected;
  const active = selected || prior?.cycle?.step || prior?.entry;
  return active && shortQuestion.test(q) ? `这笔${q}` : q;
}

const action = new RegExp(thsTradeActions.join("|"), "gu");
const traded = /成交|买卖|交易(?!流水)/u;
const month =
  /(?:\d{4}年)?\d{1,2}月|\d{4}-\d{2}|上个?月|本月|这个?月|所选月份?|该月|当月/u;
const words =
  /到底|本页|实际|查看|看看|列表|复盘|分析|打开|只看|仅看|查询|帮我|请问|一下|显示|详细|详情|明细|记录|流水|单笔|编号|同花顺|证券|代码|交易|成交|买卖|当时|刚才|这个账户|该账户|这只|那只|[那这该]一?[笔条]|手续费|费用|分摊成本|成本|余量|还剩|剩余|几股|单价|金额|数量|多少|已实现收益|已实现盈亏|净盈亏|净赚|亏损|净额|收益|盈利|利润|盈亏|赚|亏|备注|写[了的]|什么|怎么|原因|为什么|想法|操作|情况|价格|[它笔这那有没了的呢吗啊呀我请是共总计和及股价钱元块后]/gu;
const assets = /基金|股票|个股/gu;
const punctuation = /[\s，。？！、,?!：:]/gu;
const malformed =
  "请指定一条流水，例如「查看 #1-3」或「最近一笔卖出」。请核对账户序号和完整证券代码。";
const unavailable =
  "所选月份和筛选范围内没有这条流水，请核对账户、证券、操作类型和编号。";
const noAnchor = "请先查询交易流水，再用本页显示的编号指定一笔。";

function selectedOperation(
  filter: string | undefined,
  text: string,
  position: ReturnType<typeof tradePosition>
) {
  return (
    thsTradeActions.find((a) => a === filter) ??
    (traded.test(text) && position ? ("成交" as const) : undefined)
  );
}

function reference({ account, entry }: Match) {
  return `#${account}-${entry}`;
}

export function describeTrade(
  data: StoredThsMonth,
  match: Match,
  calculation?: string
): ChatResponse {
  const { account, entry, row } = match;
  const book = data.accounts[account - 1];
  if (!book) {
    return { text: unavailable };
  }
  const field = (value: string | null) => textField(data, value);
  const instrument = [row.name, row.symbol]
    .filter(Boolean)
    .map(field)
    .join(" ");
  const currency = book.currency ? field(book.currency) : "币种未知";
  const dateKind = book.kind === "fund" ? "确认日" : "入账日";
  return {
    review: {
      kind: "ths",
      month: data.month,
      revision: data.revision,
      view: "trades",
      account,
      entry,
      choices: [reference(match)],
      ...(row.symbol && field(row.symbol) !== "含敏感信息，已隐藏"
        ? { symbol: row.symbol }
        : {}),
    },
    text: [
      `流水 ${reference(match)} · 账户 ${account} · ${dateKind} ${row.date} · ${currency}`,
      `${field(row.operation)} ${instrument}\n\n数量 ${row.quantity ?? "未提供"}，单价 ${row.price ?? "未提供"}，金额 ${row.amount ?? "未提供"}，费用 ${row.fee ?? "未提供"}。`,
      `备注　${field(row.note)}`,
      calculation ??
        "金额沿用原流水正负号。仅凭这条流水无法核实持仓成本和已实现盈亏。",
    ].join("\n\n"),
  };
}

function candidates(
  data: StoredThsMonth,
  selected: Selection,
  operation: TradeDay["operation"],
  date?: string
) {
  const list: Match[] = [];
  data.accounts.forEach((account, index) => {
    if (
      (selected.account && index + 1 !== selected.account) ||
      (selected.asset && account.kind !== selected.asset)
    ) {
      return;
    }
    account.transactions.forEach((row, i) => {
      if (
        (date && date !== row.date) ||
        (selected.symbol && selected.symbol !== row.symbol)
      ) {
        return;
      }
      if (!matchesThsTradeOperation(row.operation, operation)) {
        return;
      }
      list.push({ account: index + 1, entry: i + 1, row });
    });
  });
  // As in the list, ties retain directory order and original provider order.
  // A displayed position is not evidence of execution order on the same day.
  return list.sort((a, b) => b.row.date.localeCompare(a.row.date));
}

function chooseByDate(rows: Match[], edge: Match | undefined) {
  if (!edge) {
    return unavailable;
  }
  const sameDay = rows.filter(({ row }) => row.date === edge.row.date);
  return sameDay.length === 1 ? edge : { date: edge.row.date, rows: sameDay };
}

// Rebuild a tied day's candidates using the same filters as the initial
// question. Monthly # references always point at the unfiltered source.
export function renderTradeDay(
  data: StoredThsMonth,
  scope: Scope & { tradeDay: TradeDay },
  prior?: Scope,
  matches?: Match[]
): ChatResponse {
  const { offset = 0, tradeDay } = scope;
  const rows =
    matches ?? candidates(data, scope, tradeDay.operation, tradeDay.date);
  if (!rows.length) {
    return { text: unavailable };
  }
  if (offset >= rows.length) {
    return { text: "已是最后一页。请用本页候选编号指定一笔。", review: prior };
  }
  const shown = rows.slice(offset, offset + timelinePageSize);
  const review = { ...scope, offset, choices: shown.map(reference) };
  const order = rows.length > 1 ? "缺少成交时间，无法判断同日先后。" : "";
  const range =
    rows.length > timelinePageSize
      ? `本页第 ${offset + 1}–${offset + shown.length} 笔。`
      : "";
  const more =
    offset + shown.length < rows.length ? "回复「下一页」继续。" : "";
  const lines = shown.map((item) => {
    const { row } = item;
    const security = row.symbol ? textField(data, row.symbol) : "";
    return `- ${reference(item)} ${security} ${textField(data, row.operation)}，数量 ${row.quantity ?? "未提供"}，金额 ${row.amount ?? "未提供"}`;
  });
  return {
    review,
    timeline: monthlyTimeline(data, review, rows.length),
    text: `${tradeDay.date} 有 ${rows.length} 笔匹配流水。${order}${range}请按本页编号指定一笔。${more}\n\n${lines.join("\n")}`,
  };
}

function numberOf(value: string) {
  const digit = "零一二三四五六七八九十".indexOf(value.replace("两", "二"));
  return digit > 0 ? digit : Number(value);
}

function choose(rows: Match[], text: string, prior?: Scope) {
  const ref = tag.exec(text);
  const nth = ordinal.exec(text)?.groups?.position;
  const latest = recent.exec(text)?.[0];
  if ([ref, nth, latest].filter(Boolean).length > 1) {
    return malformed;
  }
  if (nth) {
    const index = numberOf(nth) - 1;
    if (tradePosition(text) === "page") {
      const choice = prior?.choices?.[index];
      if (!choice) {
        return noAnchor;
      }
      return rows.find((match) => reference(match) === choice) ?? unavailable;
    }
    return chooseByDate(rows, rows[index]);
  }
  if (latest) {
    return chooseByDate(
      rows,
      latest.startsWith("最早") ? rows.at(-1) : rows[0]
    );
  }
  if (prior?.view !== "trades" || (ref && !prior.choices?.includes(ref[0]))) {
    return noAnchor;
  }
  const account = ref ? Number(ref.groups?.account) : prior.account;
  const entry = ref ? Number(ref.groups?.entry) : prior.entry;
  if (!(account && entry)) {
    return noAnchor;
  }
  return (
    rows.find((match) => match.account === account && match.entry === entry) ??
    unavailable
  );
}

// The caller resolves the month, account number and known security labels.
// Never discard an unrecognized filter and pick a different trade instead.
export function resolveTradeDetail(
  data: StoredThsMonth,
  text: string,
  prior: Scope | undefined,
  selection: Selection
): ChatResponse | undefined {
  const position = tradePosition(text);
  if (
    !(
      single.test(text) ||
      position ||
      (prior?.entry && (follow.test(text) || shortQuestion.test(text)))
    )
  ) {
    return undefined;
  }
  if (
    prior &&
    (prior.month !== data.month || prior.revision !== data.revision)
  ) {
    return { text: "月报已更新，请重新查看交易流水并指定编号。" };
  }
  const filters = text.match(action) ?? [];
  const kinds = text.match(assets) ?? [];
  const rest = text
    .replace(tag, " ")
    .replace(ordinal, " ")
    .replace(recent, " ")
    .replace(month, " ")
    .replace(action, " ")
    .replaceAll("股票账户", "股票")
    .replaceAll("基金账户", "基金")
    .replace(assets, " ")
    .replace(words, " ")
    .replace(punctuation, "");
  if (filters.length > 1 || kinds.length > 1 || rest) {
    return { text: malformed };
  }
  let { asset } = selection;
  if (kinds[0]) {
    asset = kinds[0] === "基金" ? "fund" : "stock";
  }
  if (selection.asset && asset !== selection.asset) {
    return { text: malformed };
  }
  const scope: Selection = {
    account: selection.account,
    symbol: selection.symbol,
    asset,
  };
  const operation = selectedOperation(filters[0], text, position);
  const rows = candidates(data, scope, operation);
  const selected = choose(rows, text, prior);
  if (typeof selected === "string") {
    return { text: selected };
  }
  if ("rows" in selected) {
    return renderTradeDay(
      data,
      {
        kind: "ths",
        month: data.month,
        revision: data.revision,
        view: "trades",
        ...scope,
        tradeDay: { date: selected.date, operation },
      },
      prior,
      selected.rows
    );
  }
  return selectedTrade(data, selected, prior);
}

function selectedTrade(data: StoredThsMonth, selected: Match, prior?: Scope) {
  const answer = describeTrade(data, selected);
  if (
    answer.review?.kind === "ths" &&
    prior?.saleSnapshotAt &&
    prior.account === selected.account &&
    prior.entry === selected.entry
  ) {
    answer.review.saleSnapshotAt = prior.saleSnapshotAt;
  }
  return answer;
}
