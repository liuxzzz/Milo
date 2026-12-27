import type { ThsHistoryAccount } from "@milo/contracts";
import type { Decimal } from "decimal.js";
import { z } from "zod";
import { Money, money, same } from "./ths-attribution.js";

type RecordDay = NonNullable<ThsHistoryAccount["attribution"]>["days"][number];
interface CalendarDay {
  calendarProfit: string | null;
  date: string;
  entries: number;
  profit: string | null;
  status: "matched" | "mismatch" | "incomplete";
}
interface Calendar {
  best: string[];
  days: CalendarDay[];
  flat: number;
  gains: number;
  losses: number;
  note: string;
  worst: string[];
}
interface Known {
  date: string;
  profit: Decimal;
}

const dateSchema = z.iso.date();
const decimal = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/iu;

function amount(raw?: string | null) {
  return raw && raw.length <= 80 && decimal.test(raw) ? money(raw) : null;
}

function subtotal(row?: RecordDay | null) {
  if (!row?.items?.length) {
    return null;
  }
  let total = new Money(0);
  for (const item of row.items) {
    const value = amount(item.profit);
    if (!value) {
      return null;
    }
    total = total.plus(value);
  }
  return total;
}

// A missing third source cannot hide a conflict between two known amounts.
function reconcile(
  account: Decimal | null,
  calendar: Decimal | null,
  items: Decimal | null
): CalendarDay["status"] {
  if (
    (account && calendar && !same(account, calendar)) ||
    (account && items && !same(account, items)) ||
    (calendar && items && !same(calendar, items))
  ) {
    return "mismatch";
  }
  return account && calendar && items ? "matched" : "incomplete";
}

function byDate<T extends { date: string }>(rows: T[]) {
  const records = new Map<string, T | null>();
  for (const row of rows) {
    // Duplicate source totals are ambiguous. Each transaction still counts.
    records.set(row.date, records.has(row.date) ? null : row);
  }
  return records;
}

function extremes(rows: Known[], direction: "best" | "worst") {
  if (!rows.length) {
    return [];
  }
  const values = rows.map(({ profit }) => profit);
  const limit =
    direction === "best" ? Money.max(...values) : Money.min(...values);
  return rows.filter(({ profit }) => profit.eq(limit)).map(({ date }) => date);
}

function coverage(days: CalendarDay[], unavailable: boolean) {
  if (unavailable) {
    return "净值日期超出所属月份，无法核实本月盈亏。";
  }
  if (!days.length) {
    return "本月截至所选日期没有日盈亏或流水记录。";
  }
  const incomplete = days.filter((d) => d.status === "incomplete").length;
  const mismatch = days.filter((d) => d.status === "mismatch").length;
  return [
    incomplete ? `${incomplete} 天缺少盈亏或品种明细，无法完整核对。` : "",
    mismatch ? `${mismatch} 天的账户、日历或品种小计不一致。` : "",
    days.some((d) => d.profit === null)
      ? "统计仅含已知账户日盈亏，缺失不补零。"
      : "",
  ].join("");
}

/** One account and one month. A trade supplies a date, never a profit. */
export function buildThsCalendar(
  book: ThsHistoryAccount,
  through: string
): Calendar {
  if (!dateSchema.safeParse(through).success) {
    return {
      days: [],
      gains: 0,
      losses: 0,
      flat: 0,
      best: [],
      worst: [],
      note: "请选择有效的截止日期。",
    };
  }
  const month = through.slice(0, 7);
  const daily = byDate(book.daily);
  const calendar = byDate(book.attribution?.days ?? []);
  const entries = new Map<string, number>();
  for (const { date } of book.transactions) {
    entries.set(date, (entries.get(date) ?? 0) + 1);
  }
  const dates = new Set([
    ...daily.keys(),
    ...calendar.keys(),
    ...entries.keys(),
  ]);
  const known: Known[] = [];
  const days: CalendarDay[] = [];
  for (const date of [...dates].sort()) {
    if (
      !date.startsWith(month) ||
      date > through ||
      !dateSchema.safeParse(date).success
    ) {
      continue;
    }
    const account = book.profitUnavailable
      ? null
      : amount(daily.get(date)?.profit);
    const row = book.profitUnavailable ? null : calendar.get(date);
    const value = amount(row?.profit);
    days.push({
      date,
      entries: entries.get(date) ?? 0,
      profit: account?.toString() ?? null,
      calendarProfit: value?.toString() ?? null,
      status: reconcile(account, value, subtotal(row)),
    });
    if (account) {
      known.push({ date, profit: account });
    }
  }
  const gains = known.filter(({ profit }) => profit.gt(0));
  const losses = known.filter(({ profit }) => profit.lt(0));
  return {
    days,
    gains: gains.length,
    losses: losses.length,
    flat: known.length - gains.length - losses.length,
    best: extremes(gains, "best"),
    worst: extremes(losses, "worst"),
    note: coverage(days, Boolean(book.profitUnavailable)),
  };
}
