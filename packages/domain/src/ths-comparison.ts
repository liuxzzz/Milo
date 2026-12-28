import type { ThsHistoryAccount } from "@milo/contracts";
import type { Decimal } from "decimal.js";
import { attributeThsPeriod } from "./ths-period.js";

export interface Window {
  books: ThsHistoryAccount[];
  end: string;
  start: string;
  through?: string | undefined;
}
type Period = ReturnType<typeof attributeThsPeriod>;
type Calendar = NonNullable<ThsHistoryAccount["attribution"]>;
type Identity = Pick<
  Calendar["items"][number],
  "market" | "type" | "symbol" | "name"
>;
export interface Series extends Identity {
  values: (Decimal | null)[];
}
interface Line extends Identity {
  after: Decimal | null;
  before: Decimal | null;
  change:
    | "gainToLoss"
    | "lossToGain"
    | "improved"
    | "declined"
    | "flat"
    | "unknown";
  delta: Decimal | null;
}
interface Comparison {
  currency: string | null;
  delta: Decimal | null;
  earlier: Period;
  later: Period;
  lines: Line[];
  note: string;
}

const unknown = /^(?:-+|未知|币种未知|null|N\/A|unknown)$/iu;
const currencyCodes = new Set(Intl.supportedValuesOf("currency"));
const decimal = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/iu;

function denomination(book: ThsHistoryAccount) {
  const code = book.currency?.trim().toUpperCase();
  return code && !unknown.test(code) ? code : null;
}

export function comparableWindows(windows: Window[]) {
  const first = windows[0]?.books[0];
  if (!first || windows.some((w) => !w.books.length)) {
    return "有区间缺少账户月报，无法确认同一账户。";
  }
  const range = windows.length === 2 ? "两个区间" : "各期";
  const books = windows.flatMap((window) => window.books);
  if (
    !first.externalId.trim() ||
    books.some(
      (book) => book.externalId !== first.externalId || book.kind !== first.kind
    )
  ) {
    return `${range}的账户或账户类型不一致，无法比较。`;
  }
  const currency = denomination(first);
  if (books.some((book) => denomination(book) !== currency)) {
    return `${range}的币种不一致或部分缺失，无法比较。`;
  }
  if (currency && !currencyCodes.has(currency)) {
    return "账本币种无法识别，无法比较。";
  }
  return { currency };
}

// Enforce the ledger's decimal syntax even for direct callers. An invalid
// amount only invalidates the affected series, not all other instruments.
function invalid({ profit }: { profit: string | null }) {
  return profit !== null && (profit.length > 80 || !decimal.test(profit));
}
function checked<T extends { profit: string | null }>(row: T) {
  return invalid(row) ? { ...row, profit: null } : row;
}
export function attributeWindow({
  books,
  start,
  end,
  through,
}: Window): Period {
  const safe = books.map((book) => {
    const { attribution } = book;
    if (!attribution) {
      return book;
    }
    const days = attribution.days.map((day) =>
      day.items?.some(invalid)
        ? { ...checked(day), items: day.items.map(checked) }
        : checked(day)
    );
    return {
      ...book,
      daily: book.daily.map(checked),
      attribution: { ...attribution, days },
    };
  });
  return attributeThsPeriod(safe, start, end, through);
}

function key(row: Identity) {
  return JSON.stringify([row.market, row.type, row.symbol]);
}

function collect(
  window: Window,
  { report }: Period,
  add: (item: Identity, value: Decimal | null) => void
) {
  if (!report) {
    return;
  }
  // Period rankings omit securities with even one invalid amount. Keep
  // their identities in the comparison, without restoring any partial sums.
  if (report.incomplete) {
    for (const book of window.books) {
      for (const day of book.attribution?.days ?? []) {
        if (day.date < window.start || day.date > window.end) {
          continue;
        }
        for (const item of day.items ?? []) {
          add(item, null);
        }
      }
    }
  }
  for (const item of report.lines) {
    add(item, item.profit);
  }
}

export function alignSecurities(entries: { window: Window; period: Period }[]) {
  const rows = new Map<string, Series>();
  for (const [index, { window, period }] of entries.entries()) {
    collect(window, period, (item, value) => {
      const id = key(item);
      const { market, type, symbol, name } = item;
      const line = rows.get(id) ?? {
        market,
        type,
        symbol,
        name,
        values: new Array<Decimal | null>(entries.length).fill(null),
      };
      line.name = name ?? line.name;
      line.values[index] = value;
      rows.set(id, line);
    });
  }
  return [...rows.values()];
}

function change(before: Decimal, after: Decimal): Line["change"] {
  if (before.gt(0) && after.lt(0)) {
    return "gainToLoss";
  }
  if (before.lt(0) && after.gt(0)) {
    return "lossToGain";
  }
  if (after.eq(before)) {
    return "flat";
  }
  return after.gt(before) ? "improved" : "declined";
}

type Movement = Identity & { delta: Decimal | null };

export function rankByDelta(a: Movement, b: Movement) {
  return (
    Number(!a.delta) - Number(!b.delta) ||
    (a.delta && b.delta ? b.delta.abs().cmp(a.delta.abs()) : 0) ||
    a.symbol.localeCompare(b.symbol) ||
    a.market.localeCompare(b.market) ||
    a.type.localeCompare(b.type)
  );
}

function reversal(row: Line) {
  return row.change === "gainToLoss" || row.change === "lossToGain";
}
function rank(a: Line, b: Line) {
  return Number(reversal(b)) - Number(reversal(a)) || rankByDelta(a, b);
}

/** Each side is attributed independently. Align by security identity, never
 * by name, and compare account amounts independently of the aligned items. */
export function compareThsPeriods(a: Window, b: Window): Comparison {
  const earlier = attributeWindow(a);
  const later = attributeWindow(b);
  const identity = comparableWindows([a, b]);
  if (typeof identity === "string") {
    return {
      earlier,
      later,
      currency: null,
      delta: null,
      lines: [],
      note: identity,
    };
  }
  const { currency } = identity;
  const notes: string[] = [];
  if (!currency) {
    notes.push("两期币种均未知，仅比较同一账户的账本原值。");
  }
  const before = earlier.report?.total;
  const after = later.report?.total;
  const delta = before && after ? after.minus(before) : null;
  if (!delta) {
    notes.push("缺少有效的账户盈亏，无法计算两期账户盈亏差额。");
  }
  if (!(earlier.report?.reconciled && later.report?.reconciled)) {
    notes.push(
      "两期未全部核对一致，仅比较已知金额，不能据此解释账户整体盈亏变化。"
    );
  }
  const lines = alignSecurities([
    { window: a, period: earlier },
    { window: b, period: later },
  ]).map(({ values, ...item }): Line => {
    const [previous = null, current = null] = values;
    return {
      ...item,
      before: previous,
      after: current,
      delta: previous && current ? current.minus(previous) : null,
      change: previous && current ? change(previous, current) : "unknown",
    };
  });
  if (lines.some((line) => !line.delta)) {
    notes.push("部分品种缺少一期或两期有效金额，不补零，不判断变化方向。");
  }
  return {
    earlier,
    later,
    currency,
    delta,
    lines: lines.sort(rank),
    note: notes.join(""),
  };
}
