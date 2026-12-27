import { z } from "zod";
import { timelinePageSize } from "./review-timeline.js";
import { reviewPeriodSchema, thsMonthKey } from "./ths-history.js";
import type { ReviewScope } from "./trades.js";

const limit = z.int().min(2).max(6);
const ordinal = z.int().positive();
const ref = z.string().regex(/^K[1-6]$/u);
const date = z.iso.date();
const money = z
  .string()
  .max(512)
  .regex(/^-?\d+(?:\.\d+)?$/u);
const amount = money.nullable();
const item = z
  .strictObject({
    ref,
    source: z.string().regex(/^C[1-9]\d{0,6}-[1-9]\d{0,4}$/u),
    sourceMonth: thsMonthKey,
    openDate: date,
    closeDate: date,
    cycleNumber: ordinal,
    days: ordinal,
    buys: ordinal,
    sells: ordinal,
    profit: amount,
    fee: amount,
  })
  .refine(
    (row) =>
      Date.parse(row.closeDate) - Date.parse(row.openDate) ===
        row.days * 86_400_000 &&
      row.closeDate.slice(0, 7) <= row.sourceMonth &&
      row.buys + row.sells <= row.days + 1 &&
      (row.fee === null) === (row.profit === null) &&
      !row.fee?.startsWith("-")
  );

type Closure = z.infer<typeof item>;

// A single provider row may include several closes. Its original month and
// C reference stay fixed even if an earlier cycle ended in a different month.
function inSequence(row: Closure, newer: Closure) {
  if (row.closeDate >= newer.openDate) {
    return false;
  }
  const sameMonth = row.sourceMonth === newer.sourceMonth;
  const sameSource = sameMonth && row.source === newer.source;
  if (newer.cycleNumber > 1) {
    return sameSource && row.cycleNumber === newer.cycleNumber - 1;
  }
  // Account numbers may change between monthly directories only.
  return (
    !sameSource &&
    row.sourceMonth === row.closeDate.slice(0, 7) &&
    (!sameMonth || row.source.split("-")[0] === newer.source.split("-")[0])
  );
}

export const reviewClosuresSchema = z
  .strictObject({
    limit,
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/u)
      .nullable(),
    items: z.array(item).min(1).max(6),
  })
  .refine(
    ({ limit: requested, items, currency }) =>
      items.length <= requested &&
      items.every((row, i) => {
        const newer = items[i - 1];
        return (
          row.ref === `K${i + 1}` &&
          (row.profit === null || !!currency) &&
          (!newer || inSequence(row, newer))
        );
      })
  );
export type ReviewClosures = z.infer<typeof reviewClosuresSchema>;

// Only the original closing row, search boundaries and ordinals travel to
// the next local question. Never trust a previous card for prices or notes.
export const closureScopeSchema = z
  .strictObject({
    history: reviewPeriodSchema,
    account: ordinal,
    index: ordinal,
    cutoff: date,
    limit,
    choices: z.array(ref).min(1).max(6),
    selected: ref.optional(),
    replay: z
      .strictObject({
        month: thsMonthKey,
        account: ordinal,
        offset: z.int().nonnegative().multipleOf(timelinePageSize),
        cycleNumber: ordinal.optional(),
        step: ordinal.optional(),
      })
      .refine(
        ({ offset, step }) =>
          !step || (step > offset && step <= offset + timelinePageSize)
      )
      .optional(),
  })
  .refine(
    (s) =>
      s.choices.every((v, i) => v === `K${i + 1}`) &&
      s.choices.length <= s.limit &&
      s.history.start.endsWith("-01") &&
      s.history.start <= s.cutoff &&
      s.cutoff <= s.history.end
  )
  .refine(({ replay, selected, choices, history, account }) => {
    if (!selected) {
      return !replay;
    }
    if (!(replay && choices.includes(selected))) {
      return false;
    }
    const last = history.end.slice(0, 7);
    if (replay.month === last) {
      return replay.account === account;
    }
    return (
      selected !== "K1" &&
      replay.month >= history.start.slice(0, 7) &&
      replay.month < last
    );
  });

export function belongsToClosures(input: {
  closures?: ReviewClosures | undefined;
  review?: ReviewScope | undefined;
  timeline?: { kind: string } | undefined;
  charts?: unknown;
  positionChart?: unknown;
  calendars?: unknown;
  curves?: unknown;
  habits?: unknown;
  allocationChart?: unknown;
  holdingFilings?: unknown;
  draftId?: unknown;
}) {
  const { closures: card, review } = input;
  const scope = review?.kind === "ths" && review.closures;
  if (!scope) {
    return !card;
  }
  if (
    input.charts ||
    input.positionChart ||
    input.calendars ||
    input.curves ||
    input.habits ||
    input.allocationChart ||
    input.holdingFilings ||
    input.draftId
  ) {
    return false;
  }
  if (!card) {
    return (
      !input.timeline ||
      (Boolean(scope.selected) && input.timeline.kind === "cycle")
    );
  }
  const [first] = card.items;
  return (
    !(scope.selected || input.timeline) &&
    scope.limit === card.limit &&
    first?.closeDate === scope.cutoff &&
    first.source === `C${scope.account}-${scope.index}` &&
    first.sourceMonth === scope.history.end.slice(0, 7) &&
    card.items.length === scope.choices.length &&
    card.items.every(
      (row, i) =>
        row.ref === scope.choices[i] && row.openDate >= scope.history.start
    )
  );
}
