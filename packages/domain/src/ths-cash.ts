import type { ThsHistoryAccount } from "@milo/contracts";
import type { Decimal } from "decimal.js";
import { z } from "zod";
import { Money, money, same } from "./ths-attribution.js";
import { thsReportCurrencyIssue } from "./ths-currency.js";
import { thsCurrencyCode } from "./ths-cycle.js";
import { monthProfitIssue, periodProfitIssues } from "./ths-profit-check.js";

type Amount = Decimal | null;
type Day = ThsHistoryAccount["daily"][number];
interface Amounts {
  bonus: Amount;
  cashProfit: Amount;
  change: Amount;
  endAsset: Amount;
  moneyIn: Amount;
  moneyOut: Amount;
  netIn: Amount;
  profit: Amount;
  startAsset: Amount;
  unexplained: Amount;
}
interface CashMonth extends Amounts {
  month: string;
  notes: string[];
  profitIssue?: string | undefined;
  rawMoneyOut: Amount;
  reconciled: boolean;
}
interface MonthPeak {
  months: string[];
  profit: Decimal;
}
interface CashAnalysis extends Amounts {
  currency: string | null;
  dayProfit: Amount;
  days: number;
  extremes?: ReturnType<typeof monthlyExtremes>;
  kind: "monthly" | "daily" | "unavailable";
  months: CashMonth[];
  notes: string[];
  reconciled: boolean;
}

const date = z.iso.date();
const numeric = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/iu;
const empty: Amounts = {
  startAsset: null,
  endAsset: null,
  change: null,
  moneyIn: null,
  moneyOut: null,
  netIn: null,
  profit: null,
  cashProfit: null,
  bonus: null,
  unexplained: null,
};

// Validate direct callers before using the same bounds as THS attribution.
// Even 1,200 months of daily values fit in Money's 216 significant digits.
function read(raw?: string | null) {
  return raw && raw.length <= 80 && numeric.test(raw) ? money(raw) : null;
}

function difference(end: Amount, start: Amount) {
  return end && start ? end.minus(start) : null;
}

function serial(day: string) {
  return Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;
}

function monthKey(index: number) {
  const year = String(Math.floor(index / 12)).padStart(4, "0");
  return `${year}-${String((index % 12) + 1).padStart(2, "0")}`;
}

function previousDay(day: string) {
  return new Date(Date.parse(day) - 86_400_000).toISOString().slice(0, 10);
}

function validDates(book: ThsHistoryAccount, month: string, through: string) {
  const belongs = (day: string) =>
    date.safeParse(day).success && day.startsWith(month) && day <= through;
  const unique = (rows: { date: string }[]) =>
    rows.every((row) => belongs(row.date)) &&
    new Set(rows.map((row) => row.date)).size === rows.length;
  // Multiple fills can share a date. Only daily totals must be unique.
  return (
    unique(book.daily) &&
    unique(book.attribution?.days ?? []) &&
    book.transactions.every((row) => belongs(row.date)) &&
    (book.cleared ?? []).every((row) => belongs(row.closeDate))
  );
}

function check(
  books: ThsHistoryAccount[],
  start: string,
  end: string,
  through: string
) {
  if (
    ![start, end, through].every((d) => date.safeParse(d).success) ||
    start > end ||
    end > through ||
    serial(end) !== serial(through)
  ) {
    return "所选日期无效或超出月报实际覆盖范围。";
  }
  const [first] = books;
  if (
    !first ||
    books.length > 1200 ||
    books.length !== serial(end) - serial(start) + 1 ||
    new Set(books).size !== books.length
  ) {
    return "所选区间缺少账户月报或有重复月报。";
  }
  const currency = thsCurrencyCode(first.currency);
  for (const [index, book] of books.entries()) {
    if (
      !book?.externalId.trim() ||
      book.externalId !== first.externalId ||
      book.kind !== first.kind
    ) {
      return "所选月份的账户或账户类型不一致。";
    }
    const code = thsCurrencyCode(book.currency);
    if (!code && book.currency?.trim()) {
      return "账户币种无法识别，无法合计。";
    }
    if (book.profitUnavailable) {
      return "净值日期超出所属月份，无法核实资产变动。";
    }
    if (!validDates(book, monthKey(serial(start) + index), through)) {
      return "月报日期无效、超出所属月份或存在重复的逐日记录。";
    }
  }
  const issue = thsReportCurrencyIssue(books);
  if (issue) {
    return `${issue}，无法合计。请分月查询。`;
  }
  return { currency };
}

function assetAtEnd(book: ThsHistoryAccount, end: string, notes: string[]) {
  const reportedRaw = book.cash?.endAsset ?? null;
  const dailyRaw = book.daily.find((row) => row.date === end)?.asset ?? null;
  const reported = read(reportedRaw);
  const daily = read(dailyRaw);
  if ((reportedRaw !== null && !reported) || (dailyRaw !== null && !daily)) {
    notes.push("期末总资产金额无效，未采用该边界。");
    return null;
  }
  if (reported && daily && !reported.eq(daily)) {
    notes.push("期末资产与同日账户总资产不一致，未采用该边界。");
    return null;
  }
  if (!reported && daily) {
    notes.push("资金汇总缺少期末资产，采用截止当日的账户总资产。");
  }
  return reported ?? daily;
}

function dailyRange(
  books: ThsHistoryAccount[],
  start: string,
  end: string,
  through: string,
  notes: string[]
) {
  const [first] = books;
  const last = books.at(-1);
  const at = (day: string, rows?: Day[]) =>
    read(rows?.find((r) => r.date === day)?.asset);
  const startAsset = start.endsWith("-01")
    ? read(first?.cash?.startAsset)
    : at(previousDay(start), first?.daily);
  const endAsset =
    end === through && last
      ? assetAtEnd(last, end, notes)
      : at(end, last?.daily);
  let dayProfit = new Money(0);
  let days = 0;
  for (const book of books) {
    for (const row of book.daily) {
      if (row.date < start || row.date > end) {
        continue;
      }
      const value = read(row.profit);
      if (value) {
        dayProfit = dayProfit.plus(value);
        days += 1;
      }
    }
  }
  const issues = periodProfitIssues(books, start, end, through);
  for (const { month, detail } of issues.slice(0, 3)) {
    notes.push(`${month} ${detail}`);
  }
  if (issues.length > 3) {
    notes.push(`共 ${issues.length} 个月未能与日盈亏核对，仅列前三个月。`);
  }
  notes.push(
    "区间未覆盖完整月报，不套用月度资金汇总，也不从资产变化倒推转账。"
  );
  if (!(startAsset && endAsset)) {
    notes.push("缺少起始日前一日或结束当日可核对的账户总资产。");
  }
  notes.push(
    days
      ? "日盈亏仅小计区间内已返回的有效记录，不代表完整区间盈亏。"
      : "区间内缺少有效日盈亏，不能按零计算。"
  );
  return {
    kind: "daily" as const,
    startAsset,
    endAsset,
    change: difference(endAsset, startAsset),
    dayProfit: days ? dayProfit : null,
    days,
  };
}

function outflow(row: CashMonth) {
  const { moneyIn, rawMoneyOut, change, profit, cashProfit, notes } = row;
  if (!rawMoneyOut || rawMoneyOut.gte(0)) {
    return rawMoneyOut;
  }
  // Do not choose a sign by minimizing a discrepancy. The signed outflow
  // must explain the exact movement using two independent P&L readings.
  if (
    moneyIn &&
    profit &&
    cashProfit?.eq(profit) &&
    change?.eq(moneyIn.plus(rawMoneyOut).plus(profit))
  ) {
    notes.push("账本转出为负数，核对资产变化和两份盈亏后已按流出处理。");
    return rawMoneyOut.neg();
  }
  notes.push("账本转出为负数，无法核实方向，未计算净转入。");
  return null;
}

function profitEvidence(
  book: ThsHistoryAccount,
  profit: Amount,
  cashProfit: Amount
) {
  const issue = monthProfitIssue(book);
  if (issue) {
    return issue;
  }
  const total = book.attribution?.total;
  if (typeof total === "string") {
    const calendar = read(total);
    if (!(profit && calendar && same(calendar, profit))) {
      return "无法核对盈亏日历总额与账户月盈亏。";
    }
  }
  if (typeof book.cash?.profit === "string" && !cashProfit) {
    return "资金汇总盈亏金额无效。";
  }
}

function analyzeMonth(
  book: ThsHistoryAccount,
  month: string,
  end: string,
  currency: string | null
): CashMonth {
  const { cash } = book;
  const notes: string[] = [];
  const startAsset = read(cash?.startAsset);
  const endAsset = assetAtEnd(book, end, notes);
  const moneyIn = read(cash?.moneyIn);
  const profit = read(book.profit);
  const cashProfit = read(cash?.profit);
  const row: CashMonth = {
    ...empty,
    month,
    startAsset,
    endAsset,
    change: difference(endAsset, startAsset),
    moneyIn: moneyIn?.gte(0) ? moneyIn : null,
    rawMoneyOut: read(cash?.moneyOut),
    profitIssue: profitEvidence(book, profit, cashProfit),
    profit,
    cashProfit,
    bonus: read(cash?.bonus),
    reconciled: false,
    notes,
  };
  if (!cash) {
    notes.push("缺少账户资金变动汇总。");
    return row;
  }
  const validBonus = cash.bonus === null || row.bonus !== null;
  if (!validBonus) {
    notes.push("分红金额无效，未计为零。");
  }
  if (!(startAsset && endAsset && row.moneyIn && row.rawMoneyOut)) {
    notes.push("期初、期末资产或转入转出金额缺失或无效，不按零处理。");
  }
  if (!(profit && cashProfit)) {
    notes.push("账户盈亏或资金汇总盈亏缺失或无效。");
  } else if (!profit.eq(cashProfit)) {
    notes.push("账户盈亏与资金汇总盈亏不一致。");
  }
  row.moneyOut = outflow(row);
  row.netIn = difference(row.moneyIn, row.moneyOut);
  // A dividend is a separately reported fact. It never modifies either
  // provider P&L figure or becomes a second source of investment income.
  row.unexplained = difference(difference(row.change, row.netIn), profit);
  row.reconciled = Boolean(
    currency &&
      !row.profitIssue &&
      validBonus &&
      profit &&
      cashProfit?.eq(profit) &&
      row.unexplained?.isZero()
  );
  return row;
}

function sum(months: CashMonth[], field: keyof Amounts) {
  let total = new Money(0);
  for (const month of months) {
    const value = month[field];
    if (!value) {
      return null;
    }
    total = total.plus(value);
  }
  return total;
}

function monthlyRange(months: CashMonth[], notes: string[]) {
  let continuous = true;
  for (const [index, row] of months.entries()) {
    const previous = months[index - 1];
    if (
      previous &&
      !(row.startAsset && previous.endAsset?.eq(row.startAsset))
    ) {
      continuous = false;
      notes.push(
        `${previous.month} 期末与 ${row.month} 期初资产缺失或不一致。`
      );
    }
    for (const note of row.notes) {
      notes.push(`${row.month} ${note}`);
    }
  }
  const startAsset = months[0]?.startAsset ?? null;
  const endAsset = months.at(-1)?.endAsset ?? null;
  const change = difference(endAsset, startAsset);
  const netIn = sum(months, "netIn");
  const profit = sum(months, "profit");
  return {
    kind: "monthly" as const,
    months,
    startAsset,
    endAsset,
    change,
    moneyIn: sum(months, "moneyIn"),
    moneyOut: sum(months, "moneyOut"),
    netIn,
    profit,
    cashProfit: sum(months, "cashProfit"),
    bonus: sum(months, "bonus"),
    unexplained: difference(difference(change, netIn), profit),
    reconciled: continuous && months.every((m) => m.reconciled),
  };
}

function includePeak(
  current: MonthPeak | undefined,
  month: string,
  profit: Decimal
) {
  if (!current || profit.abs().gt(current.profit.abs())) {
    return { months: [month], profit };
  }
  if (profit.eq(current.profit)) {
    current.months.push(month);
  }
  return current;
}

// Compare the reported account P&L, never the change in assets. Missing
// transfer data cannot change the ordering, but conflicting P&L can.
function monthlyExtremes(months: CashMonth[]) {
  let gain: MonthPeak | undefined;
  let loss: MonthPeak | undefined;
  const blocked: string[] = [];
  for (const { month, profit, cashProfit, profitIssue } of months) {
    if (!profit || profitIssue || (cashProfit && !cashProfit.eq(profit))) {
      blocked.push(month);
    } else if (profit.gt(0)) {
      gain = includePeak(gain, month, profit);
    } else if (profit.lt(0)) {
      loss = includePeak(loss, month, profit);
    }
  }
  return blocked.length ? { blocked } : { gain, loss };
}

/** The caller supplies exactly one account in chronological month order
 * and verifies each stored revision and its coverage before the last month.
 * through is the last report's actual cutoff, not the requested end date. */
export function analyzeThsCash(
  books: ThsHistoryAccount[],
  start: string,
  end: string,
  through: string
): CashAnalysis {
  const result: CashAnalysis = {
    ...empty,
    kind: "unavailable",
    currency: null,
    days: 0,
    dayProfit: null,
    notes: [],
    months: [],
    reconciled: false,
  };
  const checked = check(books, start, end, through);
  if (typeof checked === "string") {
    result.notes.push(checked);
    return result;
  }
  const { currency } = checked;
  result.currency = currency;
  if (!currency) {
    result.notes.push("币种未知，仅按同一账户账本原值列示，无法核对币种。");
  }
  if (!start.endsWith("-01") || end !== through) {
    return {
      ...result,
      ...dailyRange(books, start, end, through, result.notes),
    };
  }
  const months = books.map((book, index) => {
    const key = serial(start) + index;
    const last =
      index === books.length - 1 ? end : previousDay(`${monthKey(key + 1)}-01`);
    return analyzeMonth(book, monthKey(key), last, currency);
  });
  const report = { ...result, ...monthlyRange(months, result.notes) };
  if (currency && months.length > 1) {
    report.extremes = monthlyExtremes(months);
  }
  return report;
}
