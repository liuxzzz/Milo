import { z } from "zod";
import type { ReviewScope } from "./trades.js";

export const positionPageSize = 5;
export const positionStepLimit = 32;
const positiveIndex = z.int().positive();
const offset = z.int().nonnegative().multipleOf(positionPageSize);
const decimal = z
  .string()
  .max(320)
  .regex(/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/iu)
  .refine((v) => Number.isFinite(Number(v)));
const quantity = decimal.refine((v) => !v.startsWith("-"));
const currency = z
  .string()
  .regex(/^[A-Z]{3}$/u)
  .nullable();
const label = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}`]+$/u);

const point = z
  .strictObject({
    quantity: quantity.nullable(),
    marketValue: quantity.nullable(),
    totalAsset: decimal.nullable(),
    currency,
    accountCurrency: currency,
    weightPercent: quantity.nullable(),
  })
  .refine(
    (p) =>
      p.weightPercent === null ||
      Boolean(
        p.currency &&
          p.accountCurrency === p.currency &&
          p.marketValue &&
          p.totalAsset &&
          Number(p.totalAsset) > 0
      )
  );

const step = z.strictObject({
  date: z.iso.date(),
  action: z.enum(["建仓", "加仓", "减仓", "清仓", "重开"]),
  before: quantity,
  after: quantity,
});

const leadingZeros = /^0+/u;

// Compare non-negative decimal quantities without losing small trades when
// the two balances round to the same floating-point number.
function digitsOf(raw: string) {
  const [mantissa = "", exponent = "0"] = raw.toLowerCase().split("e");
  const [whole = "", fraction = ""] = mantissa.split(".");
  const digits = (whole + fraction).replace(leadingZeros, "");
  const places = digits.length - fraction.length + Number(exponent);
  return { digits, places };
}

function validAction(s: z.infer<typeof step>, index: number) {
  const a = digitsOf(s.before);
  const b = digitsOf(s.after);
  if (!(Number.isSafeInteger(a.places) && Number.isSafeInteger(b.places))) {
    return false;
  }
  if (!a.digits) {
    return !!b.digits && s.action === (index === 0 ? "建仓" : "重开");
  }
  if (!b.digits) {
    return s.action === "清仓";
  }
  const width = Math.max(a.digits.length, b.digits.length);
  const left = a.digits.padEnd(width, "0");
  const right = b.digits.padEnd(width, "0");
  if (a.places === b.places && left === right) {
    return false;
  }
  const increased = a.places === b.places ? left < right : a.places < b.places;
  return s.action === (increased ? "加仓" : "减仓");
}

const effects = { quantityEffect: decimal, unitValueEffect: decimal };
const data = z
  .strictObject({
    trades: z.int().nonnegative(),
    bought: quantity.nullable(),
    sold: quantity.nullable(),
    net: decimal.nullable(),
    reconciled: z.boolean(),
    opening: point.nullable(),
    closing: point.nullable(),
    weightChange: decimal.nullable(),
    weightEffects: z
      .strictObject({ ...effects, assetEffect: decimal })
      .nullable(),
    valuation: z.strictObject({ ...effects, change: decimal }).nullable(),
    steps: z.array(step).max(positionStepLimit),
  })
  .refine((d) =>
    d.reconciled
      ? Boolean(d.net && d.opening?.quantity && d.closing?.quantity)
      : !(d.weightChange || d.weightEffects || d.valuation || d.steps.length)
  )
  .refine(({ weightChange, weightEffects, opening, closing, valuation }) => {
    if (
      weightChange &&
      !(
        opening?.weightPercent &&
        closing?.weightPercent &&
        opening.currency === closing.currency
      )
    ) {
      return false;
    }
    if (weightEffects && !(weightChange && valuation)) {
      return false;
    }
    if (!valuation) {
      return true;
    }
    return Boolean(
      opening?.currency &&
        opening.currency === closing?.currency &&
        opening.currency === opening.accountCurrency &&
        closing.currency === closing.accountCurrency &&
        opening.marketValue &&
        closing.marketValue &&
        Number(opening.quantity) > 0 &&
        Number(closing.quantity) > 0
    );
  });

const item = z
  .strictObject({
    account: positiveIndex,
    symbol: label,
    label,
    start: z.iso.date(),
    end: z.iso.date(),
    ref: z
      .string()
      .regex(/^P[1-9]\d{0,6}$/u)
      .optional(),
    issue: label.optional(),
    data: data.nullable(),
  })
  .refine(({ start, end, data: d, issue }) => {
    if (start > end || Boolean(issue) === Boolean(d)) {
      return false;
    }
    if (!d?.steps.length) {
      return true;
    }
    const { steps } = d;
    return (
      steps.length === Math.min(d.trades, positionStepLimit) &&
      steps[0]?.before === d.opening?.quantity &&
      (d.trades > positionStepLimit ||
        steps.at(-1)?.after === d.closing?.quantity) &&
      steps.every((s, i) => {
        const prev = steps[i - 1];
        return (
          s.date >= start &&
          s.date <= end &&
          validAction(s, i) &&
          (!prev || (prev.date < s.date && prev.after === s.before))
        );
      })
    );
  });

const chart = z.strictObject({
  kind: z.enum(["list", "detail", "comparison"]),
  snapshotAt: z.iso.datetime().nullable(),
  count: positiveIndex,
  offset,
  canReturn: z.boolean(),
  items: z.array(item).min(1).max(positionPageSize),
});
export type ReviewPositionChart = z.infer<typeof chart>;
type Item = ReviewPositionChart["items"][number];
function listShape(c: ReviewPositionChart, first: Item) {
  const { items } = c;
  return (
    !c.canReturn &&
    c.count > 1 &&
    items.length === Math.min(positionPageSize, c.count - c.offset) &&
    new Set(items.map((i) => JSON.stringify([i.account, i.symbol]))).size ===
      items.length &&
    items.every(
      (r, i) =>
        r.ref === `P${c.offset + i + 1}` &&
        !r.data?.steps.length &&
        r.start === first.start &&
        r.end === first.end
    )
  );
}
export const reviewPositionChartSchema = chart.refine((c) => {
  const [first, second] = c.items;
  if (
    !first ||
    (!c.snapshotAt && c.items.some((r) => r.data?.opening || r.data?.closing))
  ) {
    return false;
  }
  if (c.kind === "list") {
    return listShape(c, first);
  }
  if (c.offset || c.count !== c.items.length || c.items.some((r) => r.ref)) {
    return false;
  }
  if (c.kind === "detail") {
    return c.count === 1;
  }
  return (
    !c.canReturn &&
    c.count === 2 &&
    second &&
    first.end < second.start &&
    first.account === second.account &&
    first.symbol === second.symbol
  );
});

type Scope = Extract<ReviewScope, { kind: "ths" }>;
function inRange(r: Item, period: Scope["period"]) {
  return r.start === period?.start && r.end === period.end;
}
function sameTarget(r: Item, s: Scope) {
  return r.account === s.account && r.symbol === s.symbol;
}
function matchesPosition(c: ReviewPositionChart, s: Scope) {
  const p = s.position;
  if (
    !p ||
    s.view !== "positions" ||
    s.comparison ||
    p.snapshotAt !== c.snapshotAt ||
    !c.items.every((r) => inRange(r, s.period))
  ) {
    return false;
  }
  if (c.kind === "detail") {
    return (
      !p.choices.length &&
      c.canReturn === Boolean(p.origin) &&
      c.items.every((r) => sameTarget(r, s))
    );
  }
  return (
    !p.origin &&
    c.offset === (s.offset ?? 0) &&
    p.choices.length === c.items.length &&
    c.items.every(
      (r, i) =>
        r.ref === `P${p.choices[i]}` &&
        (!s.account || r.account === s.account) &&
        (!s.symbol || s.symbol === r.symbol)
    )
  );
}
function matchesComparison(c: ReviewPositionChart, s: Scope) {
  const pair = s.comparison;
  return Boolean(
    pair &&
      s.view === "comparison" &&
      !s.period &&
      !s.position &&
      !pair.choices.length &&
      pair.snapshotAt === c.snapshotAt &&
      c.items.every(
        (r, i) => sameTarget(r, s) && inRange(r, i ? pair.later : pair.earlier)
      )
  );
}

export function belongsToPositionChart(input: {
  positionChart?: ReviewPositionChart | undefined;
  review?: ReviewScope | undefined;
  charts?: unknown;
  curves?: unknown;
  calendars?: unknown;
  allocationChart?: unknown;
  timeline?: unknown;
  draftId?: unknown;
}) {
  const { positionChart: c, review: s } = input;
  if (!c) {
    return true;
  }
  if (
    s?.kind !== "ths" ||
    s.windowRows ||
    s.cycle ||
    s.entry ||
    s.asset === "fund" ||
    s.instrument === "fund" ||
    input.charts ||
    input.curves ||
    input.calendars ||
    input.timeline ||
    input.allocationChart ||
    input.draftId
  ) {
    return false;
  }
  return c.kind === "comparison"
    ? matchesComparison(c, s)
    : matchesPosition(c, s);
}
