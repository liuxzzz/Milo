import { z } from "zod";
import type { ReviewScope } from "./trades.js";

export const allocationPageSize = 6;
const currency = z.union([
  z.string().regex(/^[A-Z]{3}$/u),
  z.literal("unknown"),
]);
const index = z.int().positive();
const pageOffset = z.int().nonnegative().multipleOf(allocationPageSize);
const positive = /^[0.]*[1-9]/u;
const scenarioCurrencies = new Set(Intl.supportedValuesOf("currency"));
const magnitude = z
  .string()
  .max(120)
  .regex(/^\d+(?:\.\d+)?(?:e[+-]?\d{1,4})?$/iu);
const percent = z
  .string()
  .regex(/^(?:100\.00|(?:0|[1-9]\d?)\.\d{2})$/u)
  .nullable();
export const allocationTargetSchema = z
  .string()
  .regex(/^(?:100(?:\.0{1,4})?|(?:0|[1-9]\d?)(?:\.\d{1,4})?)$/u);
const scenario = z
  .strictObject({
    targetPercent: allocationTargetSchema,
    targetValue: magnitude,
    delta: z
      .string()
      .max(120)
      .regex(/^-?\d+(?:\.\d+)?(?:e[+-]?\d{1,4})?$/iu),
    cash: magnitude,
    topThreeAfter: percent.unwrap(),
  })
  .refine(
    (s) => positive.test(s.targetPercent) === positive.test(s.targetValue)
  )
  .refine((s) =>
    s.delta.startsWith("-")
      ? s.cash === s.delta.slice(1) && positive.test(s.cash)
      : s.cash === "0"
  );
const label = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u);

const scope = {
  importedAt: z.iso.datetime(),
  account: index.optional(),
  currency,
  offset: pageOffset,
  selected: index.optional(),
};
export const allocationScopeSchema = z
  .strictObject({
    kind: z.literal("allocation"),
    ...scope,
  })
  .refine(
    (s) =>
      !s.selected ||
      (s.selected > s.offset && s.selected <= s.offset + allocationPageSize)
  );

const item = z.strictObject({
  account: index.optional(),
  rank: index,
  fund: z.boolean(),
  symbol: label,
  name: label.nullable(),
  marketValue: magnitude.nullable(),
  quantity: z
    .string()
    .max(120)
    .regex(/^-?\d+(?:\.\d+)?(?:e[+-]?\d{1,4})?$/iu)
    .nullable(),
  weightPercent: percent,
});
const rowCount = z.strictObject({ account: index, count: index });
function matchesAccounts(chart: {
  currency: string;
  accountCount: number;
  account?: number | undefined;
  count: number;
  offset: number;
  items: z.infer<typeof item>[];
  byAccount?: z.infer<typeof rowCount>[] | undefined;
}) {
  const { byAccount, items, offset } = chart;
  if (!byAccount) {
    return true;
  }
  if (chart.currency !== "unknown") {
    return false;
  }
  let total = 0;
  let last = 0;
  for (const { account, count } of byAccount) {
    if (
      account <= last ||
      account > chart.accountCount ||
      (chart.account && chart.account !== account)
    ) {
      return false;
    }
    last = account;
    // Only the intersection with the current page has individual rows.
    const end = total + count;
    for (
      let i = Math.max(total, offset);
      i < Math.min(end, offset + items.length);
      i += 1
    ) {
      if (items[i - offset]?.account !== account) {
        return false;
      }
    }
    total = end;
  }
  return total === chart.count;
}
export const allocationChartSchema = z
  .strictObject({
    ...scope,
    accountCount: index,
    byAccount: z.array(rowCount).min(1).optional(),
    currencies: z.array(currency).min(1).max(17_577),
    count: index,
    total: magnitude.nullable(),
    topThreePercent: percent,
    largestPercent: percent,
    items: z.array(item).min(1).max(allocationPageSize),
    scenario: scenario.optional(),
  })
  .refine(matchesAccounts)
  .refine((chart) => {
    const validWeights = chart.total !== null && positive.test(chart.total);
    const unknown = chart.currency === "unknown";
    return (
      (!chart.account || chart.account <= chart.accountCount) &&
      chart.currencies.includes(chart.currency) &&
      new Set(chart.currencies).size === chart.currencies.length &&
      chart.items.length ===
        Math.min(allocationPageSize, chart.count - chart.offset) &&
      (!chart.selected ||
        chart.items.some((row) => row.rank === chart.selected)) &&
      (!chart.scenario ||
        (validWeights &&
          scenarioCurrencies.has(chart.currency) &&
          chart.items.some(
            (row) =>
              row.rank === chart.selected &&
              row.symbol.trim() &&
              row.symbol.trim() !== "已隐藏"
          ))) &&
      (!unknown || chart.total === null) &&
      (chart.topThreePercent !== null) === validWeights &&
      (chart.largestPercent !== null) === validWeights &&
      Number(chart.largestPercent) <= Number(chart.topThreePercent) &&
      chart.items.every(
        (row, i) =>
          row.rank === chart.offset + i + 1 &&
          (unknown
            ? !!row.account &&
              row.account <= chart.accountCount &&
              (!chart.account || chart.account === row.account)
            : !row.account) &&
          (row.weightPercent !== null) === validWeights &&
          (chart.total === null || row.marketValue !== null) &&
          (row.rank !== 1 || row.weightPercent === chart.largestPercent) &&
          Number(row.weightPercent) <=
            Number(chart.items[i - 1]?.weightPercent ?? chart.largestPercent)
      )
    );
  });
export type AllocationChart = z.infer<typeof allocationChartSchema>;

export function allocationMode(t: {
  allocation?: true | undefined;
  local?: true | undefined;
  historyMonth?: string | undefined;
  holdingsOnly?: true | undefined;
}) {
  return (
    !t.allocation || Boolean(t.local && !t.historyMonth && !t.holdingsOnly)
  );
}

export function belongsToAllocation(t: {
  review?: ReviewScope | undefined;
  allocationChart?: AllocationChart | undefined;
  charts?: unknown;
  calendars?: unknown;
  curves?: unknown;
  draftId?: unknown;
}) {
  if (t.review?.kind !== "allocation") {
    return !t.allocationChart;
  }
  if (t.charts || t.calendars || t.curves || t.draftId) {
    return false;
  }
  const chart = t.allocationChart;
  if (!chart) {
    return true;
  }
  const { review } = t;
  return (
    chart.importedAt === review.importedAt &&
    chart.account === review.account &&
    chart.currency === review.currency &&
    chart.offset === review.offset &&
    chart.selected === review.selected
  );
}
