import type { ThsHistoryAccount } from "@milo/contracts";
import type { Decimal } from "decimal.js";
import { z } from "zod";
import { Money } from "./ths-attribution.js";
import { buildThsCalendar } from "./ths-calendar.js";
import { buildThsCurve } from "./ths-curve.js";
import { thsCurrencyCode } from "./ths-cycle.js";

type Calendar = NonNullable<ThsHistoryAccount["attribution"]>;
type Instrument = Calendar["items"][number];
type Leader = Omit<Instrument, "profit"> & { profit: string; ties: number };
interface Leaders {
  drag?: Leader;
  gain?: Leader;
}
interface Day extends Leaders {
  date: string;
  drawdownPct: string | null;
  entries: number;
  profit: string | null;
  status: "matched" | "incomplete" | "mismatch";
}

const unknown = /^(?:-+|未知|币种未知|null|N\/A|unknown)$/iu;
const conflict = "逐日品种代码重复或市场、品种存在冲突，无法核对回撤归因。";
const invalidDates = "日历日期重复或账本记录超出所属月份，请重新同步后核对。";
const iso = z.iso.date();

// The calendar has already checked every amount and reconciled all three
// sources. Compare signed extremes without rounding; break ties by code.
function leaders(items: Instrument[]) {
  const result: Leaders = {};
  for (const { name, symbol, market, type, profit } of items) {
    if (!profit) {
      continue;
    }
    const amount = new Money(profit);
    if (amount.isZero()) {
      continue;
    }
    const side = amount.gt(0) ? "gain" : "drag";
    const prior = result[side];
    const rank = prior ? amount.abs().cmp(new Money(prior.profit).abs()) : 1;
    const candidate = {
      name,
      symbol,
      market,
      type,
      profit: amount.toString(),
      ties: 1,
    };
    if (rank > 0) {
      result[side] = candidate;
    } else if (prior && rank === 0) {
      result[side] = {
        ...(prior.symbol < symbol ? prior : candidate),
        ties: prior.ties + 1,
      };
    }
  }
  return result;
}

function identify(
  items: Instrument[],
  identities: Map<string, string>,
  used: Set<string>
) {
  const seen = new Set<string>();
  for (const { symbol, market, type } of items) {
    const key = JSON.stringify([market, type]);
    const previous = identities.get(symbol);
    if (
      [symbol, market, type].some((s) => !s.trim() || unknown.test(s.trim())) ||
      seen.has(symbol) ||
      (previous && key !== previous)
    ) {
      return false;
    }
    identities.set(symbol, key);
    used.add(symbol);
    seen.add(symbol);
  }
  return true;
}

interface Period {
  identities: Map<string, string>;
  points: Map<string, string>;
  start: string;
  trough: string;
}
function dailyItems(book: ThsHistoryAccount, month: string, period: Period) {
  const { start, trough, identities } = period;
  const details = new Map<string, Instrument[]>();
  const used = new Set<string>();
  const included = (date: string) =>
    date.startsWith(month) && iso.safeParse(date).success;
  for (const { date, items } of book.attribution?.days ?? []) {
    if (date < start || date > trough) {
      continue;
    }
    if (!included(date) || details.has(date)) {
      return invalidDates;
    }
    if (items && !identify(items, identities, used)) {
      return conflict;
    }
    details.set(date, items ?? []);
  }
  // Monthly totals are never a substitute for a missing day. Use only
  // their identifiers to detect contradictory metadata for a daily item.
  if (
    book.attribution?.items.some(
      ({ symbol, market, type }) =>
        used.has(symbol) &&
        identities.get(symbol) !== JSON.stringify([market, type])
    )
  ) {
    return conflict;
  }
  if (book.transactions.some((row) => !included(row.date))) {
    return invalidDates;
  }
  return details;
}

function monthDays(book: ThsHistoryAccount, period: Period): Day[] | string {
  const { start, trough, points } = period;
  // buildThsCurve verifies that each book has observations for exactly
  // one month. Transactions and calendar entries can extend past its last NAV.
  const month = book.daily[0]?.date.slice(0, 7);
  if (!month || month < start.slice(0, 7) || month > trough.slice(0, 7)) {
    return [];
  }
  const details = dailyItems(book, month, period);
  if (typeof details === "string") {
    return details;
  }
  const end = new Date(`${month}-01T00:00:00Z`);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  const calendar = buildThsCalendar(book, end.toISOString().slice(0, 10));
  const days: Day[] = [];
  for (const { date, profit, entries, status } of calendar.days) {
    if (date < start || date > trough) {
      continue;
    }
    days.push({
      date,
      profit,
      entries,
      status,
      drawdownPct: points.get(date) ?? null,
      ...(status === "matched" && leaders(details.get(date) ?? [])),
    });
  }
  return days;
}

function summarize(items: Day[]) {
  let known = 0;
  let total = new Money(0);
  let low = new Money(0);
  let high = new Money(0);
  for (const { profit } of items) {
    if (profit === null) {
      continue;
    }
    const value = new Money(profit);
    total = total.plus(value);
    known += 1;
    if (value.lt(low)) {
      low = value;
    }
    if (value.gt(high)) {
      high = value;
    }
  }
  const dates = (limit: Decimal) =>
    limit.isZero()
      ? []
      : items
          .filter((row) => row.profit === limit.toString())
          .map((row) => row.date);
  return {
    known,
    profit: known ? total.toString() : null,
    best: dates(high),
    worst: dates(low),
  };
}

/** Reuse the full curve's observed, rebased drawdown. A transaction adds
 * a recorded day, never an inferred profit, NAV or contribution. */
export function buildThsDrawdownDays(
  books: ThsHistoryAccount[],
  start: string,
  end: string
) {
  const { drawdown, maxDrawdownPct, points, note } = buildThsCurve(
    books,
    start,
    end
  );
  if (maxDrawdownPct === null) {
    return note;
  }
  if (!drawdown) {
    return "这些净值记录没有发生回撤，无法选择回撤区间。";
  }
  for (const { currency } of books) {
    if (
      currency?.trim() &&
      !unknown.test(currency.trim()) &&
      !thsCurrencyCode(currency)
    ) {
      return "账本币种无法识别，无法核对回撤期间的盈亏。";
    }
  }
  const { peak, trough } = drawdown;
  const begin =
    peak < start
      ? start
      : new Date(Date.parse(peak) + 86_400_000).toISOString().slice(0, 10);
  const period: Period = {
    start: begin,
    trough,
    points: new Map(points.map((p) => [p.date, p.drawdownPct])),
    identities: new Map(),
  };
  const items: Day[] = [];
  for (const book of books) {
    const days = monthDays(book, period);
    if (typeof days === "string") {
      return days;
    }
    items.push(...days);
  }
  items.sort((a, b) => a.date.localeCompare(b.date));
  const currency = thsCurrencyCode(books[0]?.currency ?? null);
  return {
    peak,
    trough,
    start: begin,
    maxDrawdownPct,
    currency,
    items,
    ...summarize(items),
  };
}
