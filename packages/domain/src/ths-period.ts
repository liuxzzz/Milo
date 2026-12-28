import type { ThsHistoryAccount } from "@milo/contracts";
import type { Decimal } from "decimal.js";
import { z } from "zod";
import {
  type attributeThsAccount,
  type ContributionLine,
  Money,
  money,
  same,
} from "./ths-attribution.js";
import { directoryUnit, thsReportCurrencyIssue } from "./ths-currency.js";
import { periodProfitIssues } from "./ths-profit-check.js";

type Report = NonNullable<ReturnType<typeof attributeThsAccount>>;
type Calendar = NonNullable<ThsHistoryAccount["attribution"]>;
type Day = Calendar["days"][number];
type Totals = Map<string, ContributionLine | null>;
interface Period {
  days: number;
  lastDay?: string | undefined;
  note: string;
  profitIssues?: ReturnType<typeof periodProfitIssues>;
  report: Report | null;
}

const day = z.iso.date();
const legacy = "旧版月报缺少逐日品种明细，请重新同步所选月份。";
const noRows = "所选区间没有可用的盈亏日历记录，不按零计算。";
const wrongMonth = "账本日期重复或超出所属月份，请重新同步后核对。";
const partial =
  "品种盈亏和小计仅涵盖已返回的有效明细，不能据此确定整个区间的实际盈亏。";
const dateLimit = 3;

function month(date: string) {
  return Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));
}

function checkBooks(
  books: ThsHistoryAccount[],
  start: string,
  end: string
): string | undefined {
  const [first] = books;
  if (
    !(day.safeParse(start).success && day.safeParse(end).success) ||
    start > end
  ) {
    return "请选择有效的起止日期。";
  }
  if (!first || books.length !== month(end) - month(start) + 1) {
    return "所选区间缺少完整月报，请先同步相关月份。";
  }
  if (
    !first.externalId.trim() ||
    books.some(
      (b) => b.externalId !== first.externalId || b.kind !== first.kind
    )
  ) {
    return "所选月份的账户或账户类型不一致，无法合并。";
  }
  const issue = thsReportCurrencyIssue(books);
  if (issue) {
    return `${issue}，无法合并。请分月查询。`;
  }
  if (books.some((b) => b.profitUnavailable)) {
    return "净值日期超出所属月份，无法核实整个区间的盈亏。";
  }
  return undefined;
}

function indexDays<T extends { date: string }>(
  rows: T[],
  into: Map<string, T>,
  expected: number,
  start: string,
  end: string
) {
  for (const row of rows) {
    if (
      !day.safeParse(row.date).success ||
      month(row.date) !== expected ||
      into.has(row.date)
    ) {
      return false;
    }
    if (row.date >= start && row.date <= end) {
      into.set(row.date, row);
    }
  }
  return true;
}

// A missing amount on even one date makes this instrument's period result
// unknown. Never rank a partial sum as a complete security contribution.
function collectItems(items: Calendar["items"], totals: Totals) {
  let subtotal = new Money(0);
  let complete = items.length > 0;
  for (const item of items) {
    const key = JSON.stringify([item.market, item.type, item.symbol]);
    const prior = totals.get(key);
    const profit = money(item.profit);
    if (!profit) {
      totals.set(key, null);
      complete = false;
      continue;
    }
    subtotal = subtotal.plus(profit);
    if (prior !== null) {
      totals.set(key, {
        ...item,
        name: item.name ?? prior?.name ?? null,
        profit: prior ? prior.profit.plus(profit) : profit,
      });
    }
  }
  return complete ? subtotal : null;
}

function aligned(a: Decimal | null, b: Decimal | null) {
  return Boolean(a && b && same(a, b));
}

function dayIssues(
  account: Decimal | null,
  value: Decimal | null,
  subtotal: Decimal | null,
  record?: Day
): string[] {
  const reasons: string[] = [];
  if (!account) {
    reasons.push("缺少有效的账户日盈亏，不按零计算。");
  }
  if (!value) {
    reasons.push("缺少有效的日历盈亏，不按零计算。");
  }
  if (record && !record.items?.length) {
    reasons.push("有日期未返回品种明细，无法核对当天的小计。");
  }
  if (!(account && value && subtotal)) {
    reasons.push(partial);
  }
  if (
    (account && value && !same(account, value)) ||
    (value && subtotal && !same(value, subtotal)) ||
    (account && subtotal && !same(account, subtotal))
  ) {
    reasons.push("单日账户盈亏、日历盈亏或品种小计不一致。");
  }
  return reasons;
}

function issueDates(dates: string[]) {
  const sample = dates.slice(0, dateLimit).join("、");
  return `共 ${dates.length} 天未能核对（${sample}${dates.length > dateLimit ? " 等" : ""}）。`;
}

// Only the portion of each report inside the query is known to be empty.
function missingSlices(indices: number[], start: string, end: string) {
  const labels = indices.slice(0, dateLimit).map((index) => {
    const date = new Date(start);
    date.setUTCMonth(date.getUTCMonth() + index, 1);
    const from = index === 0 ? start : date.toISOString().slice(0, 10);
    date.setUTCMonth(date.getUTCMonth() + 1, 0);
    const last = date.toISOString().slice(0, 10);
    const to = last < end ? last : end;
    return from === to ? from : `${from} 至 ${to}`;
  });
  const more = indices.length > dateLimit ? ` 等 ${indices.length} 段` : "";
  return `${labels.join("、")}${more} 没有盈亏记录，无法核实完整区间。`;
}

function compare(
  dates: string[],
  calendar: Map<string, Day>,
  daily: Map<string, ThsHistoryAccount["daily"][number]>,
  notes: Set<string>
): Report {
  const totals: Totals = new Map();
  let total: Decimal | null = new Money(0);
  let calendarTotal: Decimal | null = new Money(0);
  const unmatched: string[] = [];
  for (const date of dates) {
    const record = calendar.get(date);
    const account = money(daily.get(date)?.profit ?? null);
    const value = money(record?.profit ?? null);
    const subtotal = collectItems(record?.items ?? [], totals);
    total = total && account ? total.plus(account) : null;
    calendarTotal = calendarTotal && value ? calendarTotal.plus(value) : null;
    const issues = dayIssues(account, value, subtotal, record);
    if (issues.length) {
      unmatched.push(date);
      for (const reason of issues) {
        notes.add(reason);
      }
    }
  }
  const daysAgree = !unmatched.length;
  if (!daysAgree) {
    notes.add(issueDates(unmatched));
  }
  const lines = [...totals.values()]
    .filter((row) => row !== null)
    .sort((a, b) => b.profit.cmp(a.profit) || a.symbol.localeCompare(b.symbol));
  const incomplete = totals.size - lines.length;
  if (incomplete) {
    notes.add("缺少有效金额的品种已从区间排行中排除。");
  }
  const subtotal = lines.reduce(
    (sum, row) => sum.plus(row.profit),
    new Money(0)
  );
  const calendarAgrees = aligned(total, calendarTotal);
  return {
    total,
    calendarTotal,
    calendarAgrees,
    daysAgree,
    subtotal,
    difference: total && lines.length ? total.minus(subtotal) : null,
    incomplete,
    reconciled: Boolean(
      lines.length &&
        !incomplete &&
        daysAgree &&
        calendarAgrees &&
        aligned(total, subtotal) &&
        aligned(calendarTotal, subtotal)
    ),
    lines,
  };
}

/** One monthly book per calendar month, starting with the month of start.
 * Daily evidence alone determines amounts. Check full reports separately. */
export function attributeThsPeriod(
  books: ThsHistoryAccount[],
  start: string,
  end: string,
  through?: string
): Period {
  const issue = checkBooks(books, start, end);
  if (issue) {
    return { report: null, note: issue, days: 0 };
  }
  const calendar = new Map<string, Day>();
  const daily = new Map<string, ThsHistoryAccount["daily"][number]>();
  const notes = new Set<string>();
  if (!books.some(directoryUnit)) {
    notes.add("币种未知，仅按同一账户的账本原值汇总。");
  }
  const emptyMonths: number[] = [];
  for (const [index, book] of books.entries()) {
    if (!book.attribution) {
      return { report: null, note: legacy, days: 0 };
    }
    const expected = month(start) + index;
    const before = calendar.size + daily.size;
    if (
      !(
        indexDays(book.attribution.days, calendar, expected, start, end) &&
        indexDays(book.daily, daily, expected, start, end)
      )
    ) {
      return { report: null, note: wrongMonth, days: 0 };
    }
    if (before === calendar.size + daily.size) {
      emptyMonths.push(index);
    }
  }
  // Count every reported day, even if only one series supplied a value.
  // Neither source establishes whether an unreported date was a trading day.
  const dates = [...new Set([...calendar.keys(), ...daily.keys()])].sort();
  const days = dates.length;
  const lastDay = dates.at(-1);
  const profitIssues = periodProfitIssues(books, start, end, through);
  if (emptyMonths.length) {
    const note = days ? missingSlices(emptyMonths, start, end) : noRows;
    return { report: null, note, days, lastDay, profitIssues };
  }
  const oldDates = dates.filter(
    (d) => calendar.has(d) && !calendar.get(d)?.items
  );
  if (oldDates.length) {
    return {
      report: null,
      note: legacy + issueDates(oldDates),
      days,
      lastDay,
      profitIssues,
    };
  }
  const report = compare(dates, calendar, daily, notes);
  if (profitIssues.length) {
    report.reconciled = false;
    const months = profitIssues.slice(0, 3).map((entry) => entry.month);
    const more = profitIssues.length > months.length ? " 等" : "";
    notes.add(
      `${months.join("、")}${more} 的月报与逐日盈亏未核对一致，区间金额仅为已返回的日盈亏小计。`
    );
  }
  return { report, note: [...notes].join(""), days, lastDay, profitIssues };
}
