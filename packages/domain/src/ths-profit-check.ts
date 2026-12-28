import type { ThsHistoryAccount } from "@milo/contracts";
import type { Decimal } from "decimal.js";
import { Money, money, same } from "./ths-attribution.js";

const numeric = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/iu;

function value(raw: string | null) {
  return raw && raw.length <= 80 && numeric.test(raw) ? money(raw) : null;
}

function display(amount: Decimal) {
  return !amount.isZero() && amount.toDecimalPlaces(2).isZero()
    ? amount.toSignificantDigits(12).toString()
    : amount.toFixed(2);
}

// Compare only the P&L of one account and the same reporting window. No
// monthly amount is used to fill missing days or attributed to a security.
export function monthProfitIssue(book: ThsHistoryAccount) {
  if (!book.daily.length) {
    return;
  }
  const reported = value(book.profit);
  if (!reported) {
    return "缺少有效的账户月盈亏，无法与日盈亏核对。";
  }
  let total = new Money(0);
  for (const day of book.daily) {
    const amount = value(day.profit);
    if (!amount) {
      return "日盈亏记录中有无效或缺失金额，无法与账户月盈亏核对。";
    }
    total = total.plus(amount);
  }
  if (!same(reported, total)) {
    return `账户月盈亏 ${display(reported)}，日盈亏小计 ${display(total)}，两者差额 ${display(reported.minus(total))}。`;
  }
}

// The first and last months may be partial. The final report can cover
// month-to-date only when the caller supplies its actual stored cutoff.
export function periodProfitIssues(
  books: ThsHistoryAccount[],
  start: string,
  end: string,
  through?: string
) {
  const next = new Date(end);
  next.setUTCDate(next.getUTCDate() + 1);
  const wholeLast =
    through === undefined ? next.getUTCDate() === 1 : end === through;
  const issues: { month: string; detail: string }[] = [];
  for (const [index, book] of books.entries()) {
    if (
      (index === 0 && !start.endsWith("-01")) ||
      (index === books.length - 1 && !wholeLast)
    ) {
      continue;
    }
    if (book.daily.some((day) => day.date < start || day.date > end)) {
      continue;
    }
    const issue = monthProfitIssue(book);
    const date = book.daily[0]?.date;
    if (issue && date) {
      issues.push({ month: date.slice(0, 7), detail: issue });
    }
  }
  return issues;
}
