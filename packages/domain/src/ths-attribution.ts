import type { ThsHistoryAccount } from "@milo/contracts";
import { Decimal } from "decimal.js";

type Calendar = NonNullable<ThsHistoryAccount["attribution"]>;
type Instrument = Calendar["items"][number];
export type ContributionLine = Omit<Instrument, "profit"> & { profit: Decimal };
export const Money = Decimal.clone({ precision: 216 });

// Compare provider totals at two decimal places, but round only after
// accumulating. A calendar row is a monetary contribution, not a return.
export function money(value: string | null) {
  if (value === null) {
    return null;
  }
  // Reject very large negative exponents before Decimal underflows to zero.
  if (Math.abs(Number(value.toLowerCase().split("e")[1] ?? 0)) > 144) {
    return null;
  }
  const result = new Money(value);
  // Bounds also prevent formatting compact exponents as unbounded labels.
  return result.isFinite() && Math.abs(result.e) <= 60 ? result : null;
}

export function same(a: Decimal, b: Decimal) {
  return (
    a.toDecimalPlaces(2).eq(b.toDecimalPlaces(2)) &&
    a.minus(b).toDecimalPlaces(2).isZero()
  );
}

function compareDays(
  days: Calendar["days"],
  account: ThsHistoryAccount,
  calendarTotal: Decimal | null,
  total: Decimal | null
) {
  const daily = new Map(account.daily.map((d) => [d.date, money(d.profit)]));
  if (!days.length || days.length !== daily.size || !calendarTotal || !total) {
    return false;
  }
  let sum = new Money(0);
  let recordedSum = new Money(0);
  for (const day of days) {
    const recorded = daily.get(day.date);
    const value = money(day.profit);
    if (!(value && recorded && same(value, recorded))) {
      return false;
    }
    sum = sum.plus(value);
    recordedSum = recordedSum.plus(recorded);
  }
  return (
    same(sum, calendarTotal) &&
    same(recordedSum, total) &&
    same(sum, recordedSum)
  );
}

/** Compare one account at a time. The ledger doesn't always identify its
 * reporting currency, so a portfolio-wide sum or ranking would be unsafe. */
export function attributeThsAccount(account: ThsHistoryAccount) {
  const evidence = account.attribution;
  if (!evidence || account.profitUnavailable) {
    return null;
  }
  const lines: ContributionLine[] = [];
  let subtotal = new Money(0);
  for (const item of evidence.items) {
    const profit = money(item.profit);
    if (profit !== null) {
      lines.push({ ...item, profit });
      subtotal = subtotal.plus(profit);
    }
  }
  const total = money(account.profit);
  const calendarTotal = money(evidence.total);
  const incomplete = evidence.items.length - lines.length;
  const calendarAgrees = Boolean(
    total && calendarTotal && same(total, calendarTotal)
  );
  const daysAgree = compareDays(evidence.days, account, calendarTotal, total);
  const difference = total && lines.length ? total.minus(subtotal) : null;
  const matches = Boolean(total && same(total, subtotal));
  return {
    total,
    calendarTotal,
    calendarAgrees,
    daysAgree,
    subtotal,
    difference,
    incomplete,
    reconciled: Boolean(
      lines.length && !incomplete && matches && calendarAgrees && daysAgree
    ),
    lines: lines.sort(
      (a, b) => b.profit.cmp(a.profit) || a.symbol.localeCompare(b.symbol)
    ),
  };
}

// Show both the strongest contributors and the largest detractors on the
// first page, even when many small gains outnumber a large loss.
export function contributionRanking(
  lines: ContributionLine[],
  direction?: "gain" | "loss"
) {
  const positive = lines.filter((row) => row.profit.gt(0));
  const negative = lines.filter((row) => row.profit.lt(0)).reverse();
  if (direction === "gain") {
    return positive;
  }
  if (direction === "loss") {
    return negative;
  }
  const ordered: ContributionLine[] = [];
  for (let i = 0; i < Math.max(positive.length, negative.length); i += 1) {
    const up = positive[i];
    const down = negative[i];
    if (up) {
      ordered.push(up);
    }
    if (down) {
      ordered.push(down);
    }
  }
  return ordered.concat(lines.filter((row) => row.profit.isZero()));
}
