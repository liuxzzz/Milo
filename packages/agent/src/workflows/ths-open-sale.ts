import type { ReviewScope, ThsHistoryAccount } from "@milo/contracts";
import {
  analyzeThsPosition,
  thsCurrencyCode,
  thsTradeSide,
} from "@milo/domain";
import { itemMatches } from "./ths-contribution.js";
import { endDay, rangeMonths } from "./ths-cycle-evidence.js";
import { selectPositionPoints } from "./ths-position-points.js";
import type { ReadPositionSnapshots } from "./ths-position-review.js";
import type { WindowSource } from "./ths-window-rows.js";

type Scope = Extract<ReviewScope, { kind: "ths" }>;
type Source = Pick<WindowSource, "start" | "end" | "months">;
type Row = ThsHistoryAccount["transactions"][number];
type Analysis = ReturnType<typeof analyzeThsPosition>;
interface Input {
  book: ThsHistoryAccount;
  read: ReadPositionSnapshots | undefined;
  row: Row;
  scope: Scope;
  signal: AbortSignal;
  source: Source;
}
interface Check {
  snapshotAt?: string;
  stale?: true;
  text: string;
}

// The existing boundary reader uses the mainland 15:00 close. Do not
// apply that clock to foreign markets, even with matching balances.
const mainlandMarket =
  /^(?:SH|SZ|BJ|SSE|SZSE|BSE|XSHG|XSHE|沪市|深市|北交所)$/iu;
const mainlandStock =
  /^(?:00[0-3]|30[01]|60[0135]|68[89]|[48]\d{2}|92\d)\d{3}$/u;
const cashOnly =
  /^(?:银证转账|银证转入|银证转出|银行转证券|证券转银行|入金|出金|存款|取款|结息|利息入账)$/u;
const zero = /^[+-]?0+(?:\.0*)?$/u;

function cashMovement(trade: Row) {
  return (
    !trade.name &&
    (trade.quantity === null || zero.test(trade.quantity)) &&
    cashOnly.test(trade.operation)
  );
}

function otherInstrument(book: ThsHistoryAccount, symbol: string) {
  const report = book.attribution;
  return (
    report &&
    [report.items, ...report.days.map((d) => d.items)].some((items) =>
      items?.some(
        (item) =>
          item.symbol === symbol &&
          !(itemMatches(item.type, "stock") && mainlandMarket.test(item.market))
      )
    )
  );
}

function stockAccount(
  month: Source["months"][number],
  externalId: string,
  currency: string,
  symbol: string,
  { start, end }: Source
) {
  const matches = month.accounts.filter((a) => a.externalId === externalId);
  const [account] = matches;
  if (
    matches.length !== 1 ||
    account?.kind !== "stock" ||
    account.profitUnavailable
  ) {
    return `无法确认 ${month.month} 同一股票账户的完整流水。`;
  }
  if (thsCurrencyCode(account.currency) !== currency) {
    return "各月账户币种缺失或不一致。";
  }
  if (otherInstrument(account, symbol)) {
    return "该代码的市场或品种无法确认为境内普通股票。";
  }
  if (
    account.cleared?.some(
      (c) =>
        (!c.symbol || c.symbol === symbol) &&
        c.closeDate >= start &&
        c.closeDate <= end
    )
  ) {
    return "区间内另有清仓记录，无法确认连续持仓。请在清仓月核对。";
  }
  return account;
}

function appendTrades(
  rows: Row[],
  account: ThsHistoryAccount,
  symbol: string,
  { start, end }: Source
) {
  for (const trade of account.transactions) {
    if (trade.date < start || trade.date > end) {
      continue;
    }
    if (!(trade.symbol || cashMovement(trade))) {
      return false;
    }
    if (trade.symbol === symbol) {
      rows.push(trade);
    }
  }
  return true;
}

// The visible list may be restricted to sales, one date or one page. Replay
// the complete ledger of this account for the selected window only.
function evidence({ book, row, source }: Input) {
  const { start, end, months } = source;
  const { symbol } = row;
  const currency = thsCurrencyCode(book.currency);
  if (
    !currency ||
    currency !== "CNY" ||
    !symbol ||
    !mainlandStock.test(symbol)
  ) {
    return "暂时只能按境内股票收盘时间核对人民币普通股票卖出，请检查市场、代码和币种。";
  }
  if (
    row.date < start ||
    row.date > end ||
    thsTradeSide(row.operation) !== "卖出"
  ) {
    return "无法定位区间内的普通股票卖出。";
  }
  const keys = rangeMonths(start.slice(0, 7), end.slice(0, 7));
  const books: ThsHistoryAccount[] = [];
  const rows: Row[] = [];
  for (const [index, key] of keys.entries()) {
    const month = months[index];
    if (
      month?.month !== key ||
      month.through < (index === keys.length - 1 ? end : endDay(key))
    ) {
      return `缺少 ${key} 的完整月报。`;
    }
    const account = stockAccount(
      month,
      book.externalId,
      currency,
      symbol,
      source
    );
    if (typeof account === "string") {
      return account;
    }
    books.push(account);
    if (!appendTrades(rows, account, symbol, source)) {
      return "区间内有证券流水缺少代码，无法核实完整买卖。";
    }
  }
  const through = months.at(-1)?.through;
  if (!through || keys.length !== months.length || !rows.includes(row)) {
    return "无法从完整月报定位原流水。";
  }
  return { books, currency, rows, symbol, through };
}

function openingSource(result: Analysis, total: string | undefined) {
  if (result.opening?.quantity?.isZero()) {
    return "期初为空仓。";
  }
  return total === undefined
    ? "期初成本按账本单位成本乘持仓数量计算，未追溯此前交易。"
    : "期初采用账本总成本。";
}

function unresolved(result: Analysis) {
  if (
    result.opening?.quantity?.isZero() &&
    result.opening.marketValue === null
  ) {
    return "期初零持仓与账本市值无法核对，请检查期初快照。";
  }
  if (result.effects.some((step) => step.after.isZero())) {
    return "区间内持仓已归零，请在清仓月核对完整持有期。";
  }
  if (result.cost?.matches === false) {
    return "复算的期末单位成本与账本不一致，请核对成本口径。";
  }
  if (result.cost?.matches === null) {
    return "缺少有效的期末账本单位成本。";
  }
  return (
    result.notes.find(
      (note) => !(note.includes("估值") || note.startsWith("初始成本"))
    ) ?? "期初或期末的总成本与单位成本未核对一致。"
  );
}

export async function checkOpenSale(input: Input): Promise<Check> {
  const {
    scope,
    source: { start, end },
    row,
    read,
    signal,
  } = input;
  const ledger = evidence(input);
  if (typeof ledger === "string") {
    return { text: ledger };
  }
  const snapshots = (await read?.(start, end)) ?? [];
  signal.throwIfAborted();
  const [current] = snapshots;
  const snapshotAt = current?.source === "ths" ? current.importedAt : null;
  const versions = [
    scope.saleSnapshotAt,
    scope.windowRows?.saleSnapshotAt,
    scope.position?.snapshotAt,
    scope.comparison?.snapshotAt,
  ];
  if (
    versions.some((version) => version !== undefined && version !== snapshotAt)
  ) {
    return {
      text: "持仓快照已更新，请重新查询交易流水后再核对。",
      stale: true,
    };
  }
  if (!snapshotAt) {
    return {
      text: `缺少同花顺的期初和期末收盘持仓快照。需要 ${start} 前一天和 ${end} 的记录。`,
    };
  }
  const points = selectPositionPoints({
    ...ledger,
    start,
    end,
    snapshots,
    strictBoundaries: true,
  });
  const { opening, closing } = points;
  if (!(opening && closing)) {
    const missing = [!opening && "期初", !closing && "期末"]
      .filter(Boolean)
      .join("和");
    return {
      text: `缺少可核对的${missing}收盘持仓快照。${points.notes.join("")}`,
    };
  }
  const { currency, rows } = ledger;
  const result = analyzeThsPosition({
    currency,
    rows,
    opening: opening.point,
    closing: closing.point,
  });
  // The domain emits no sales if any same-day ordering is ambiguous.
  const sale = result.sales.find((s) => s.date === row.date);
  if (!sale) {
    return { text: unresolved(result) };
  }
  const { realized, netProceeds, basis, before, after, remaining } = sale;
  const startCost = openingSource(result, opening.point.holding?.costBasis);
  return {
    snapshotAt,
    text: [
      `**这笔卖出已实现盈亏 ${realized.gt(0) ? "+" : ""}${realized.toFixed(2)} ${currency}**`,
      `卖出净额 ${netProceeds.toFixed(2)}（已扣费用 ${row.fee}），按含费移动加权平均法计算，分摊成本 ${basis.toFixed(2)}。卖出前后持股 ${before} → ${after}，当笔卖出后剩余成本 ${remaining.toFixed(2)}。`,
      `核对范围 ${start} 至 ${end}，共 ${rows.length} 笔。${startCost}两端收盘快照（${opening.asOf}、${closing.asOf}）与流水数量相符，期末账本单位成本 ${result.closing?.costPrice} 核对一致。仅计该笔已实现盈亏，不含余仓浮动盈亏。`,
    ].join("\n\n"),
  };
}
