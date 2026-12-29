import type { ChatResponse, ReviewTimeline } from "@milo/contracts";
import { timelinePageSize as pageSize } from "@milo/contracts";
import { holdCurrencyConflict, thsTradeSide } from "@milo/domain";
import { rangeLabel } from "./ths-comparison-report.js";
import { timelineItem } from "./ths-timeline.js";
import { textField } from "./ths-trade-detail.js";
import type { WindowContext } from "./ths-window-context.js";
import type { WindowScope } from "./ths-window-query.js";
import type {
  WindowClosing,
  WindowSource,
  WindowTrade,
} from "./ths-window-rows.js";

export type Row = WindowTrade | WindowClosing;
export interface Rows {
  directory: WindowContext["directory"];
  items: Row[];
  warnings: string[];
  windows: WindowSource[];
}

const sides = { earlier: "前期", later: "后期", period: "区间" };
export const dateOf = ({ row }: Row) =>
  "date" in row ? row.date : row.closeDate;
const value = (s: string | null) => s ?? "未提供";

function fields(context: Rows, item: Row) {
  const accounts = [
    ...context.directory.accounts,
    ...context.windows.flatMap((w) => w.months.flatMap((m) => m.accounts)),
  ];
  const safe = (s: string | null) => textField({ accounts }, s);
  const { row, book, side, account } = item;
  const label = [row.name, row.symbol].filter(Boolean).map(safe).join(" ");
  const unit = book.currency ? safe(book.currency) : "币种未知";
  const origin = `${sides[side]} · ${dateOf(item)} · 账户 ${account} · ${label} · ${unit}`;
  return { safe, origin };
}

function line(context: Rows, item: Row, n: number) {
  const { row } = item;
  const { safe, origin } = fields(context, item);
  if ("date" in row) {
    return `- L${n} · ${origin} · ${safe(row.operation)}，数量 ${value(row.quantity)}，金额 ${value(row.amount)}，费用 ${value(row.fee)}`;
  }
  const count = row.cycleCount;
  const label = count && count > 1 ? `清仓（汇总 ${count} 次）` : "清仓";
  return `- D${n} · ${origin} ${label}，建仓日 ${row.openDate}，持有期盈亏 ${value(row.profit)}，费用 ${value(row.fee)}`;
}

function heading(context: Rows, scope: WindowScope) {
  const { kind, side } = scope.windowRows;
  const title = kind === "trades" ? "证券流水" : "清仓记录";
  const filter = scope.windowRows.operation;
  const periods = context.windows
    .filter((w) => !side || w.side === side)
    .map((w) => {
      const count = context.items.filter((row) => row.side === w.side).length;
      return `${sides[w.side]} ${rangeLabel(w)} · ${count} 条`;
    });
  return [`**${title}${filter ? ` · ${filter}` : ""}**`, ...periods].join(
    "  \n"
  );
}

function timeline(
  context: Rows,
  scope: WindowScope,
  selected?: number
): ReviewTimeline | undefined {
  const { kind, offset } = scope.windowRows;
  const page = context.items.slice(offset, offset + pageSize);
  if (kind !== "trades" || !page.length) {
    return;
  }
  const accounts = [
    ...context.directory.accounts,
    ...context.windows.flatMap((w) => w.months.flatMap((m) => m.accounts)),
  ];
  const items = page.map(({ row, side, book, sourceAccount }, index) => {
    if (!("date" in row)) {
      throw new Error("Expected a dated trade");
    }
    const ref = `L${offset + index + 1}`;
    return {
      ...timelineItem(
        { accounts },
        {
          row,
          ref,
          account: sourceAccount,
          book: book.kind,
          currency: book.currency,
          currencyConflict: holdCurrencyConflict([book]),
        }
      ),
      side,
    };
  });
  return {
    kind: "window",
    offset,
    count: context.items.length,
    items,
    selected: selected ? `L${selected}` : undefined,
  };
}

export function listRows(
  context: Rows,
  scope: WindowScope,
  notice?: string
): ChatResponse {
  const { kind, offset } = scope.windowRows;
  const { items, warnings } = context;
  const page = items.slice(offset, offset + pageSize);
  const choices = page.map((_, i) => i + 1 + offset);
  const more =
    items.length > offset + page.length ? "回复「下一页」继续。" : "";
  const guide =
    kind === "trades"
      ? "回复本页 L 编号查单价、费用和备注。"
      : "回复本页 D 编号复盘这段持有期。";
  const note =
    kind === "trades"
      ? "按入账日或确认日倒序，同日顺序仅用于展示。金额沿用账本正负号。"
      : "按清仓日倒序，持有期盈亏可能包含区间外的交易。";
  const single = scope.position ? "返回仓位" : "返回区间盈亏";
  const back = scope.comparison ? "返回两期盈亏" : single;
  return {
    timeline: timeline(context, scope),
    review: {
      ...scope,
      windowRows: {
        ...scope.windowRows,
        choices,
        selected: undefined,
        saleSnapshotAt: undefined,
        replay: undefined,
      },
    },
    text: [
      heading(context, scope),
      notice,
      page.map((row, i) => line(context, row, offset + i + 1)).join("\n") ||
        "当前范围内未找到可核实的匹配记录。",
      ...warnings,
      `${page.length ? guide + more : ""}回复「${back}」可回看原区间。`,
      `同花顺投资账本 · ${note}`,
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}

export function tradeDetail(
  context: Rows,
  scope: WindowScope,
  item: WindowTrade,
  calculation?: string
): ChatResponse {
  const { row, month, sourceAccount, entry } = item;
  const { safe, origin } = fields(context, item);
  const { selected } = scope.windowRows;
  const wording = item.book.kind === "fund" ? "确认日" : "入账日";
  const sale =
    item.book.kind === "stock" && thsTradeSide(row.operation) === "卖出";
  return {
    timeline: timeline(context, scope, selected),
    review: scope,
    text: [
      `**流水 L${selected}** · ${origin}`,
      `${safe(row.operation)} · ${wording} ${row.date}。数量 ${value(row.quantity)}，单价 ${value(row.price)}，金额 ${value(row.amount)}，费用 ${value(row.fee)}。`,
      `备注　${safe(row.note)}`,
      `原月报 ${month.month} · 流水 #${sourceAccount}-${entry}。原编号使用当月的账户顺序。`,
      ...context.warnings,
      calculation ??
        (sale
          ? "可追问「这笔卖出赚了多少」，用清仓记录或两端持仓快照核对。"
          : ""),
      "同花顺投资账本 · 金额沿用原流水正负号。回复「返回列表」可继续选择。",
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}
