import type { ChatResponse } from "@milo/contracts";
import { timelinePageSize as pageSize } from "@milo/contracts";
import { nextPage } from "./review-query.js";
import { reviewThsComparison } from "./ths-comparison-review.js";
import { comparisonTag } from "./ths-comparison-selection.js";
import { requestedCycle } from "./ths-cycle-choice.js";
import { reviewThsPeriod } from "./ths-period-review.js";
import { reviewThsPositions } from "./ths-position-review.js";
import { withRedemption } from "./ths-redemption-review.js";
import { backToTimeline, previousPage } from "./ths-timeline.js";
import {
  selectWindow,
  type Turn,
  type WindowContext,
  windowContext,
} from "./ths-window-context.js";
import { windowCycle } from "./ths-window-cycle.js";
import {
  asksTotalFees,
  backToList,
  backToReport,
  cycleTopic,
  edgeOf,
  filters,
  invalidRow,
  isRowFollowUp,
  originalRef,
  positionTag,
  recognized,
  requestedAction,
  rowOrdinal,
  rowTag,
  type Scope,
  stepTag,
  stripTag,
  unknownFilter,
  type WindowScope,
  wantsWindow,
} from "./ths-window-query.js";
import {
  operationMatches,
  type WindowTrade,
  windowRows,
} from "./ths-window-rows.js";
import {
  dateOf,
  listRows,
  type Row,
  type Rows,
  tradeDetail,
} from "./ths-window-text.js";

const holding = /仓位/u;
const selectedTopic =
  /这笔|那笔|这一笔|刚才那笔|该笔|最近一笔|最后一笔|最早一笔/u;
const invalidChange =
  /账户|账号|前期|后期|两期|同期|全部|所有|第一段|第二段|前一段|后一段/u;
const stock = /股票|个股/u;
const fund = /基金/u;
const missingChoice = /这笔|那笔|这一笔|该笔/u;
const backMonth =
  "原流水号只用于核对原月报。请回复本页 L 或 D 编号，或切到对应月份后问「所选月交易流水」。";

function sourceRows(context: WindowContext, scope: WindowScope): Rows | string {
  const { operation, side, date, kind } = scope.windowRows;
  const { directory } = context;
  const windows = context.windows.filter((w) => !side || side === w.side);
  if (!windows.length) {
    return "请先指定两个区间，再按前期或后期选择。";
  }
  const result = windowRows(directory, windows, {
    account: scope.account,
    symbol: scope.symbol,
    market: scope.comparison?.market,
    instrument: scope.instrument,
    asset: scope.asset,
    operation,
  });
  if (typeof result === "string") {
    return result;
  }
  const all = kind === "trades" ? result.trades : result.closings;
  const items = date ? all.filter((r) => dateOf(r) === date) : all;
  return {
    directory,
    windows: context.windows,
    items,
    warnings: result.warnings,
  };
}

function numberSelected(scope: WindowScope, q: string) {
  const { choices, kind, selected } = scope.windowRows;
  const tag = rowTag.exec(q);
  const nth = rowOrdinal(q);
  if (tag && nth) {
    return;
  }
  if (tag) {
    const label = kind === "trades" ? "L" : "D";
    if (tag.groups?.type?.toUpperCase() !== label) {
      return;
    }
    return Number(tag.groups?.index);
  }
  if (nth) {
    return choices[nth - 1];
  }
  return selected ?? (choices.length === 1 ? choices[0] : undefined);
}

function isTrade(item: Row): item is WindowTrade {
  return "date" in item.row;
}

function conflicts(scope: WindowScope, item: Row, q: string) {
  const { replay } = scope.windowRows;
  if (
    (stepTag.test(q) && (!replay || rowTag.test(q) || rowOrdinal(q))) ||
    (stock.test(q) && scope.instrument !== "stock") ||
    (fund.test(q) && scope.instrument !== "fund")
  ) {
    return true;
  }
  const operation = requestedAction(q);
  if (operation === null) {
    return true;
  }
  if (!operation || (replay && !rowTag.test(q) && !rowOrdinal(q))) {
    return false;
  }
  return !(isTrade(item) && operationMatches(item.row.operation, operation));
}

async function showItem(
  turn: Turn,
  rows: Rows,
  scope: WindowScope,
  index: number,
  q: string
): Promise<ChatResponse> {
  const page = scope.windowRows;
  if (
    page.choices.length !==
      Math.min(rows.items.length - page.offset, pageSize) ||
    page.choices.some((choice, i) => choice !== page.offset + i + 1)
  ) {
    return { text: "原列表与本页编号不符，请重新查询区间流水或清仓记录。" };
  }
  const item = rows.items[index - 1];
  if (!(item && page.choices.includes(index))) {
    return { text: invalidRow, review: scope };
  }
  if (conflicts(scope, item, q)) {
    return {
      text: "请核对本页编号及对应的品种和买卖方向，每次只选一条记录。",
      review: scope,
    };
  }
  const replay = index === page.selected ? page.replay : undefined;
  const saleSnapshotAt =
    index === page.selected ? page.saleSnapshotAt : undefined;
  const narrowed = {
    ...scope,
    windowRows: { ...page, selected: index, replay, saleSnapshotAt },
  };
  if (isTrade(item) && !replay && !cycleTopic.test(q) && !stepTag.test(q)) {
    return await withRedemption(turn, tradeDetail(rows, narrowed, item), {
      month: item.month,
      account: item.sourceAccount,
      entry: item.entry,
      pinned: rows.windows.flatMap((w) => w.months),
    });
  }
  return await windowCycle(turn, narrowed, rows, item, q);
}

function showEdge(turn: Turn, rows: Rows, scope: WindowScope, q: string) {
  const { items } = rows;
  const edge = edgeOf(q) === "oldest" ? items.at(-1) : items[0];
  if (!edge) {
    return listRows(rows, scope);
  }
  const date = dateOf(edge);
  const matches = items.filter((item) => dateOf(item) === date);
  const page = { ...scope.windowRows, date, choices: [1] };
  const narrow = { ...scope, windowRows: page };
  const sameDay = { ...rows, items: matches };
  if (matches.length !== 1) {
    return listRows(
      sameDay,
      narrow,
      "同日多笔记录缺少时间，无法判断先后，请按本页编号选择。"
    );
  }
  return showItem(turn, sameDay, narrow, 1, q);
}

function isNavigation(q: string) {
  return (
    nextPage.test(q) ||
    previousPage.test(q) ||
    backToTimeline.test(q) ||
    requestedCycle(q) !== undefined
  );
}

function movePage(rows: Rows, scope: WindowScope, q: string) {
  const page = scope.windowRows;
  const offset = page.offset + (previousPage.test(q) ? -pageSize : pageSize);
  if (offset < 0) {
    return { text: "已经是第一页。", review: scope };
  }
  if (offset >= rows.items.length) {
    return { text: "已是最后一页。", review: scope };
  }
  return listRows(rows, { ...scope, windowRows: { ...page, offset } });
}

function pageAction(
  turn: Turn,
  context: WindowContext,
  scope: WindowScope,
  q: string
): Promise<ChatResponse> | ChatResponse {
  const page = scope.windowRows;
  if (page.offset % pageSize) {
    return { text: "区间页码无效，请重新查询交易时间线。" };
  }
  if (backToList(q) && page.date) {
    const original = {
      ...scope,
      windowRows: { ...page, date: undefined, offset: 0 },
    };
    const all = sourceRows(context, original);
    return typeof all === "string" ? { text: all } : listRows(all, original);
  }
  const rows = sourceRows(context, scope);
  if (typeof rows === "string") {
    return { text: rows };
  }
  if (backToList(q) || (backToTimeline.test(q) && !page.replay)) {
    return listRows(rows, scope);
  }
  if ((nextPage.test(q) || previousPage.test(q)) && !page.replay) {
    return movePage(rows, scope, q);
  }
  if (
    !isNavigation(q) &&
    (!recognized(stripTag(q)) ||
      comparisonTag.test(q) ||
      positionTag.test(q) ||
      invalidChange.test(q) ||
      edgeOf(q))
  ) {
    return { text: unknownFilter, review: scope };
  }
  const n = numberSelected(scope, q);
  if (!(n && page.choices.includes(n))) {
    return { text: invalidRow, review: scope };
  }
  return showItem(turn, rows, scope, n, q);
}

async function report(turn: Turn, q: string, scope: Scope) {
  const prior = { ...scope, windowRows: undefined };
  const next = { ...turn, prior };
  const position = holding.test(q);
  const anchor = prior.symbol ? "这只" : "";
  if (scope.comparison) {
    return await reviewThsComparison(
      next,
      anchor + (position ? "同期仓位" : "两期盈亏")
    );
  }
  if (position) {
    return await reviewThsPositions(next, `${anchor}仓位呢`);
  }
  return await reviewThsPeriod(next, `${anchor}收益归因呢`);
}

function start(turn: Turn, context: WindowContext, prior?: Scope) {
  const selected = selectWindow(context);
  if (typeof selected === "string") {
    return { text: selected, review: prior };
  }
  const { scope, text } = selected;
  const request = filters(
    text,
    context.resumed ? prior?.windowRows : undefined
  );
  if (typeof request === "string") {
    return { text: request, review: prior };
  }
  const fresh = {
    ...scope,
    windowRows: { ...request, offset: 0, choices: [] },
  };
  const rows = sourceRows(context, fresh);
  if (typeof rows === "string") {
    return { text: rows, review: prior };
  }
  if (edgeOf(text)) {
    return showEdge(turn, rows, fresh, text);
  }
  if (missingChoice.test(text) && !(context.resumed && prior?.windowRows)) {
    return { text: invalidRow, review: prior };
  }
  if (selectedTopic.test(text) && rows.items.length === 1) {
    return showItem(
      turn,
      rows,
      { ...fresh, windowRows: { ...fresh.windowRows, choices: [1] } },
      1,
      text
    );
  }
  return listRows(rows, fresh);
}

export async function reviewWindowRows(
  turn: Turn,
  q: string
): Promise<ChatResponse | undefined> {
  const { prior } = turn;
  if (!wantsWindow(q, turn.today, prior)) {
    return;
  }
  if (originalRef.test(q) && prior?.windowRows) {
    return { text: backMonth, review: prior };
  }
  if (prior?.windowRows && (comparisonTag.test(q) || positionTag.test(q))) {
    return {
      text: "请先返回两期盈亏或仓位列表，再使用对应的 B 或 P 编号。",
      review: prior,
    };
  }
  const context = await windowContext(turn, q);
  if (!context || "text" in context) {
    return context;
  }
  const page = context.resumed ? prior?.windowRows : undefined;
  if (asksTotalFees(q) && !page?.replay) {
    return {
      text: "目前可逐笔核对费用。请先查交易流水，再回复本页 L 编号。整段持有期的费用可在清仓复盘中核对。",
      review: prior,
    };
  }
  if (page && prior) {
    if (backToReport(q)) {
      return await report(turn, q, prior);
    }
    if (isNavigation(q) || backToList(q) || isRowFollowUp(q, page)) {
      return await pageAction(turn, context, { ...prior, windowRows: page }, q);
    }
  }
  if (rowTag.test(q) || stepTag.test(q) || rowOrdinal(q)) {
    return { text: invalidRow, review: prior };
  }
  return await start(turn, context, prior);
}
