import type { TradeEntry } from "@milo/contracts";
import { Decimal } from "decimal.js";
import {
  attributeTrades,
  dayBefore,
  type ReviewWindow,
  type TradeEffect,
} from "./trades.js";

const titles = {
  summary: "期间盈亏与贡献",
  trades: "交易流水",
  calendar: "已实现盈亏日历",
  behavior: "交易复盘",
};
export type TradeView = keyof typeof titles;
type Book = ReturnType<typeof attributeTrades>[number];
type Line = Book["lines"][number];
const Money = Decimal.clone({ precision: 64 });

// Keep user text inside inline code. In particular, notes cannot create links.
const unsafe = /[`\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
function literal(value: string) {
  return `\`${value.replace(unsafe, " ").trim() || "—"}\``;
}

function identity(item: Pick<TradeEntry, "account" | "name" | "symbol">) {
  const name =
    item.name && item.symbol && item.name !== item.symbol
      ? literal(item.name)
      : "";
  return [literal(item.account), item.symbol && literal(item.symbol), name]
    .filter(Boolean)
    .join(" · ");
}

function ids(references: string[]) {
  if (!references.length) {
    return "期内无流水";
  }
  const first = references.slice(0, 6).map((id) => literal(`#${id}`));
  return (
    first.join(" ") +
    (references.length > 6 ? ` 等 ${references.length} 笔` : "")
  );
}

function amount(value: Decimal, signed = false) {
  const rounded = value.toDecimalPlaces(20).toSignificantDigits(18);
  if (rounded.isZero()) {
    return "0";
  }
  const sign = signed && value.gt(0) ? "+" : "";
  return `${value.eq(rounded) ? "" : "约 "}${sign}${rounded.toFixed(rounded.dp())}`;
}

function details(effect: TradeEffect) {
  const { entry, realized, cash, dividend, transfer } = effect;
  const { side, price, quantity, fee } = entry;
  switch (side) {
    case "买入":
    case "卖出":
      return `${side} ${quantity} × ${price}，费用 ${fee}，现金 ${amount(cash, true)}${side === "卖出" ? `，已实现 ${amount(realized, true)}` : ""}`;
    case "分红":
      return `分红 ${price}，费用 ${fee}，净分红 ${amount(dividend, true)}`;
    case "估值":
      return `收盘估值单价 ${price}`;
    default:
      return `${side} ${amount(transfer.abs())}`;
  }
}

function entryLine(effect: TradeEffect) {
  const { entry } = effect;
  const note = entry.note ? `　备注 ${literal(entry.note)}` : "";
  return `${entry.date} ${ids([entry.id])} ${identity(entry)}　${details(effect)}${note}`;
}

function transfers(book: Book, window: ReviewWindow) {
  if (window.symbol) {
    return "单个标的不分摊账户出入金。";
  }
  const rows = book.trades.filter((item) => !item.transfer.isZero());
  if (!rows.length) {
    return "期内无出入金记录。";
  }
  const incoming = rows.reduce(
    (total, item) => (item.transfer.gt(0) ? total.plus(item.transfer) : total),
    new Money(0)
  );
  return `转入 ${amount(incoming)}，转出 ${amount(incoming.minus(book.netTransfer))}，净转入 ${amount(book.netTransfer, true)}，不计收益。流水 ${ids(rows.map((item) => item.entry.id))}`;
}

function valuation(
  value: Decimal | null,
  position: Line["open"],
  date: string
) {
  if (value === null) {
    return `缺 ${date} 收盘估值`;
  }
  const { mark } = position;
  return !position.quantity.isZero() && mark
    ? `${amount(value, true)}（${mark.date} ${ids([mark.id])}）`
    : "0";
}

function contribution(line: Line, window: ReviewWindow, complete: boolean) {
  const from = valuation(line.openFloat, line.open, dayBefore(window.start));
  const to = valuation(line.closeFloat, line.close, window.end);
  const metric = complete && line.profit ? line.profit : line.settled;
  const change = `数量 ${amount(line.open.quantity)} → ${amount(line.close.quantity)}，浮盈 ${from} → ${to}。`;
  return `- ${identity(line)}　${amount(metric, true)}（已实现 ${amount(line.realized, true)}，净分红 ${amount(line.dividend, true)}）。${change}${ids(line.ids)}`;
}

function summary(book: Book, window: ReviewWindow) {
  const lines = [transfers(book, window)];
  const hasTrades = book.trades.some(
    ({ entry }) => entry.symbol && entry.side !== "估值"
  );
  if (!(hasTrades || book.lines.some((line) => line.open.quantity.gt(0)))) {
    return [...lines, "没有证券交易或持仓可供计算。"];
  }
  const settled = book.realized.plus(book.dividends);
  lines.push(
    `已实现 ${amount(book.realized, true)}，净分红 ${amount(book.dividends, true)}，合计 ${amount(settled, true)}。费用 ${amount(book.fees)}，已计入成本、卖出净额或净分红。`
  );
  if (book.profit) {
    lines.push(
      `浮盈变化 ${amount(book.profit.minus(settled), true)}，期间总盈亏 **${amount(book.profit, true)}**。`,
      "按账户与标的的期间盈亏从高到低排列"
    );
  } else {
    lines.push(
      "缺少期初或期末持仓估值，无法核算期间总盈亏。以下按已实现盈亏与净分红之和从高到低排列。"
    );
  }
  lines.push(
    ...book.lines.map((row) => contribution(row, window, book.profit !== null))
  );
  return lines;
}

function calendar(book: Book) {
  const dates = new Map<
    string,
    { realized: Decimal; dividend: Decimal; ids: string[] }
  >();
  for (const { entry, realized, dividend } of book.trades) {
    if (entry.side !== "卖出" && entry.side !== "分红") {
      continue;
    }
    const day = dates.get(entry.date) ?? {
      realized: new Money(0),
      dividend: new Money(0),
      ids: [],
    };
    day.realized = day.realized.plus(realized);
    day.dividend = day.dividend.plus(dividend);
    day.ids.push(entry.id);
    dates.set(entry.date, day);
  }
  if (!dates.size) {
    return ["这段时间没有卖出或分红记录。"];
  }
  const lines = [
    `${dates.size} 天有卖出或分红，合计 ${amount(book.realized.plus(book.dividends), true)}。`,
  ];
  for (const [date, day] of dates) {
    lines.push(
      `- ${date}　${amount(day.realized.plus(day.dividend), true)}（已实现 ${amount(day.realized, true)}，净分红 ${amount(day.dividend, true)}） ${ids(day.ids)}`
    );
  }
  return lines;
}

function behavior(book: Book) {
  const buys = book.trades.filter(({ entry }) => entry.side === "买入");
  const sales = book.trades
    .filter(({ entry }) => entry.side === "卖出")
    .sort((a, b) => b.realized.cmp(a.realized));
  const deals = [...buys, ...sales];
  if (!deals.length) {
    return ["这段时间没有买卖记录。"];
  }
  const fees = deals.reduce(
    (total, item) => total.plus(item.entry.fee),
    new Money(0)
  );
  const lines = [
    `买入 ${buys.length} 笔，卖出 ${sales.length} 笔，买卖费用合计 ${amount(fees)}。`,
  ];
  if (sales.length) {
    const wins = sales.filter((item) => item.realized.gt(0)).length;
    const losses = sales.filter((item) => item.realized.lt(0)).length;
    const rate = new Money(wins).times(100).div(sales.length).toFixed(2);
    lines.push(
      `卖出盈利 ${wins} 笔，亏损 ${losses} 笔，持平 ${sales.length - wins - losses} 笔。盈利笔数占 ${rate}%，合计已实现 ${amount(book.realized, true)}。`
    );
    const [best] = sales;
    const worst = sales.at(-1);
    if (best?.realized.gt(0)) {
      lines.push(`单笔盈利最多　${entryLine(best)}`);
    }
    if (worst?.realized.lt(0)) {
      lines.push(`单笔亏损最多　${entryLine(worst)}`);
    }
  } else {
    lines.push("尚无卖出记录，无法评估已实现盈亏。");
  }
  const notes = book.trades.filter(
    ({ entry }) =>
      entry.note && (entry.side === "买入" || entry.side === "卖出")
  );
  if (notes.length) {
    lines.push(
      "交易时的备注",
      ...notes.map(
        ({ entry }) =>
          `- ${entry.date} ${ids([entry.id])} ${literal(entry.note)}`
      )
    );
  }
  return lines;
}

const guidance = {
  summary:
    "按账户、代码与币种用移动加权成本核算。期间总盈亏 = 已实现盈亏 + 净分红 + 期末浮盈 − 期初浮盈。只依据导入记录，不推算账户余额或收益率。",
  calendar: "按流水日期汇总当日卖出已实现盈亏和净分红，不含浮盈变动及出入金。",
  behavior:
    "按卖出流水逐笔统计，分批卖出会分别计数。盈利笔数占比无法衡量整体收益。",
  trades: "按导入顺序列出成交、分红、估值与出入金。可用流水号复查单笔。",
};

function bounded(lines: string[]) {
  const output: string[] = [];
  let count = 0;
  for (const line of lines) {
    count += line.length + 2;
    if (count > 11_900) {
      output.push(
        "仅展示部分明细，汇总按选定范围完整计算。请缩短期间或指定账户与代码查看。"
      );
      break;
    }
    output.push(line);
  }
  return output.join("\n\n");
}

function body(book: Book, window: ReviewWindow, view: TradeView) {
  switch (view) {
    case "summary":
      return summary(book, window);
    case "calendar":
      return calendar(book);
    case "behavior":
      return behavior(book);
    case "trades":
      return book.trades.length
        ? book.trades.map((item) => `- ${entryLine(item)}`)
        : ["期内没有流水记录。"];
    default:
      throw new Error("Unknown trade report.");
  }
}

export function formatTradeReport(
  effects: readonly TradeEffect[],
  window: ReviewWindow,
  view: TradeView,
  books: Book[] = attributeTrades(effects, window)
) {
  if (window.start > window.end) {
    return "开始日期不能晚于结束日期。";
  }
  const scope = [window.account, window.symbol]
    .filter((v): v is string => Boolean(v))
    .map(literal);

  const lines = [
    [`**${titles[view]}**`, `${window.start} 至 ${window.end}`, ...scope].join(
      " · "
    ),
  ];
  if (!books.length) {
    return bounded([
      ...lines,
      "没有匹配的流水或期初持仓，请核对时间范围、账户和代码。",
    ]);
  }
  lines.push(guidance[view]);
  for (const book of books) {
    lines.push(`**${book.currency}**`, ...body(book, window, view));
  }
  return bounded(lines);
}

function samePosition(a: TradeEntry, b: TradeEntry) {
  return (
    a.account === b.account &&
    a.symbol === b.symbol &&
    a.currency === b.currency
  );
}

function holdComparison(
  effects: readonly TradeEffect[],
  effect: TradeEffect,
  focused = false
) {
  const { entry, cash } = effect;
  const mark = [...effects]
    .reverse()
    .find(
      ({ entry: row }) =>
        row.side === "估值" && row.date > entry.date && samePosition(row, entry)
    )?.entry;
  if (!mark) {
    return "缺少同账户、同标的、同币种的后续估值，暂时无法进行持有对照。";
  }
  const value = new Money(mark.price).times(entry.quantity);
  const alternative = entry.side === "卖出" ? "卖出净额" : "买入含费支出";
  const baseline = entry.side === "卖出" ? cash : cash.neg();
  if (focused) {
    const difference = amount(value.minus(baseline), true);
    return `若一直持有到 ${mark.date}，与${alternative}相比，差额为 **${difference} ${entry.currency}**。\n\n最近一条后续估值 ${ids([mark.id])} 的单价为 ${mark.price}。持有市值 ${entry.quantity} × ${mark.price} = ${amount(value)}，减去${alternative} ${amount(baseline)}，得到上述差额。\n\n仅作假设对照，忽略后续交易、分红、拆股、利息与退出费用，不能据此认定实际盈亏。`;
  }
  return `**持有对照试算**　假设这 ${entry.quantity} 份一直持有至 ${mark.date}，按流水 ${ids([mark.id])} 估值单价 ${mark.price}，市值为 ${amount(value)}，较该笔${alternative} ${amount(baseline)} 相差 ${amount(value.minus(baseline), true)}。忽略后续交易、分红、拆股、利息与退出费用，不能据此认定实际盈亏。`;
}

// Replay rows already carry the moving basis. Walking back to flat avoids
// attributing the cost of a previous, fully closed position to a new one.
function costHistory(effects: readonly TradeEffect[], selected: TradeEffect) {
  const rows: TradeEffect[] = [];
  for (const item of effects) {
    if (item === selected) {
      break;
    }
    if (!samePosition(item.entry, selected.entry)) {
      continue;
    }
    if (item.after.isZero()) {
      rows.length = 0;
    } else if (item.entry.side === "买入" || item.entry.side === "卖出") {
      rows.push(item);
    }
  }
  const lines: string[] = [];
  if (rows.length) {
    lines.push("本轮持仓在这笔成交前的成本变化");
  }
  for (const [index, item] of rows.entries()) {
    if (rows.length > 8 && index >= 3 && index < rows.length - 4) {
      if (index === 3) {
        lines.push(`中间 ${rows.length - 7} 笔未逐项列出，均已计入成本。`);
      }
      continue;
    }
    const { entry, cash, costBefore, costAfter, after } = item;
    const adjustment =
      entry.side === "买入"
        ? `计入成本 ${amount(cash.neg())}`
        : `结转成本 ${amount(costBefore.minus(costAfter))}`;
    lines.push(
      `- ${entry.date} ${ids([entry.id])} ${entry.side} ${entry.quantity} × ${entry.price}，费用 ${entry.fee}，${adjustment}。剩余 ${amount(after)} 份，总成本 ${amount(costAfter)}。`
    );
  }
  return lines;
}

function explainCost(effects: readonly TradeEffect[], effect: TradeEffect) {
  const { entry, before, after, costBefore, costAfter, cash, realized } =
    effect;
  if (entry.side === "买入") {
    return [
      `本次买入计入成本 **${amount(cash.neg())} ${entry.currency}**，即 ${entry.quantity} × ${entry.price} + 费用 ${entry.fee}。`,
      `原成本 ${amount(costBefore)} 加上本次支出，总成本为 ${amount(costAfter)}。持仓数量由 ${amount(before)} 增至 ${amount(after)}，移动加权平均成本为 ${amount(costAfter)} ÷ ${amount(after)} = ${amount(costAfter.div(after))}。`,
      ...costHistory(effects, effect),
    ];
  }
  const avg = amount(costBefore.div(before));
  const basis = amount(costBefore.minus(costAfter));
  return [
    `本笔卖出结转成本 **${basis} ${entry.currency}**。卖出前的移动加权平均成本为 ${amount(costBefore)} ÷ ${amount(before)} = ${avg}，本次卖出 ${entry.quantity} 份，按该均价结转。`,
    `卖出净额为 ${entry.quantity} × ${entry.price} − 费用 ${entry.fee} = ${amount(cash)}。已实现盈亏为 ${amount(cash)} − ${basis} = ${amount(realized, true)}。卖出后剩余 ${amount(after)} 份，总成本 ${amount(costAfter)}。`,
    ...costHistory(effects, effect),
  ];
}

export function formatSingleTrade(
  effects: readonly TradeEffect[],
  id: string,
  focus?: "cost" | "hold" | "note"
) {
  const effect = effects.find((item) => item.entry.id === id);
  if (!effect) {
    return "没有找到这笔流水，请核对导入文件中的流水号。";
  }
  const { entry, before, after, costBefore, costAfter } = effect;
  if (focus) {
    const reference = `${entry.date} ${ids([entry.id])} ${identity(entry)} · ${entry.side} · ${entry.currency}`;
    if (focus === "note") {
      return bounded([
        reference,
        entry.note
          ? `原始备注　${literal(entry.note)}`
          : "这笔流水没有填写备注。",
      ]);
    }
    if (entry.side !== "买入" && entry.side !== "卖出") {
      return bounded([
        reference,
        "这条流水没有买卖成交，无法计算该笔成交成本或持有差额。",
      ]);
    }
    const response =
      focus === "cost"
        ? explainCost(effects, effect)
        : [holdComparison(effects, effect, true)];
    return bounded([reference, ...response]);
  }
  const lines = [`**单笔复查 · ${entry.currency}**`, entryLine(effect)];
  if (!entry.symbol) {
    return bounded([...lines, "出入金只改变现金，不计入投资收益。"]);
  }
  lines.push(
    `持仓数量 ${amount(before)} → ${amount(after)}，持仓总成本 ${amount(costBefore)} → ${amount(costAfter)}。`
  );
  if (entry.side === "卖出") {
    lines.push(
      `移动加权法结转成本 ${amount(costBefore.minus(costAfter))}，已实现盈亏按卖出净额减去结转成本计算。`
    );
  }
  if (entry.side === "买入" || entry.side === "卖出") {
    lines.push(holdComparison(effects, effect));
  }
  if (entry.side === "估值") {
    const value = after.times(entry.price);
    lines.push(
      `按该笔收盘价，持仓市值 ${amount(value)}，浮动盈亏 ${amount(value.minus(costAfter), true)}。`
    );
  }
  return bounded(lines);
}
