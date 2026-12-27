import { z } from "zod";
import type { ReviewScope } from "./trades.js";

export const timelinePageSize = 6;
const index = z.int().positive();
const numeric = z.string().regex(/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/iu);
const reported = numeric.max(80).nullable();
const derived = numeric.max(512);
const text = z
  .string()
  .min(1)
  .max(513)
  .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}`]+$/u);
const monthly = z.string().regex(/^#[1-9]\d{0,6}-[1-9]\d{0,4}$/u);
const reference = z.union([monthly, z.string().regex(/^[TL][1-9]\d{0,8}$/u)]);
const item = z
  .strictObject({
    ref: reference,
    date: z.iso.date(),
    account: index,
    book: z.enum(["stock", "fund"]),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/u)
      .nullable(),
    label: text,
    operation: text,
    side: z.enum(["earlier", "later", "period"]).optional(),
    price: reported,
    quantity: reported,
    amount: reported,
    fee: reported,
    phase: z.enum(["建仓", "加仓", "减仓", "清仓"]).optional(),
    before: derived.optional(),
    after: derived.optional(),
    basis: derived.optional(),
    realized: derived.optional(),
  })
  .refine((r) => {
    if (!r.phase) {
      return !(r.before || r.after || r.basis || r.realized);
    }
    if (!(r.before && r.after && r.quantity) || r.book !== "stock") {
      return false;
    }
    const sale = r.phase === "减仓" || r.phase === "清仓";
    return r.basis
      ? Boolean(
          r.currency &&
            r.fee &&
            r.price &&
            r.amount &&
            Boolean(r.realized) === sale
        )
      : !r.realized;
  });

const timeline = z.strictObject({
  kind: z.enum(["month", "window", "cycle"]),
  offset: z.int().nonnegative().multipleOf(timelinePageSize),
  count: index,
  selected: reference.optional(),
  items: z.array(item).min(1).max(timelinePageSize),
});
export type ReviewTimeline = z.infer<typeof timeline>;
function correctStep(t: ReviewTimeline, i: number) {
  const [first] = t.items;
  const row = t.items[i];
  const prior = t.items[i - 1];
  const n = t.offset + i + 1;
  if (!row) {
    return false;
  }
  if (
    row.ref !== `T${n}` ||
    row.book !== "stock" ||
    Boolean(row.phase) !== Boolean(first?.phase) ||
    Boolean(row.basis) !== Boolean(first?.basis)
  ) {
    return false;
  }
  return (
    !row.phase ||
    ((row.phase === "建仓") === (n === 1) &&
      (row.phase === "清仓") === (n === t.count) &&
      (!prior || (prior.date < row.date && prior.after === row.before)))
  );
}

function correctOrder(t: ReviewTimeline) {
  const cycle = t.kind === "cycle";

  return t.items.every((row, i) => {
    const prior = t.items[i - 1];
    if (prior && (cycle ? prior.date > row.date : prior.date < row.date)) {
      return false;
    }
    if (Boolean(row.side) !== (t.kind === "window") || (!cycle && row.phase)) {
      return false;
    }
    if (t.kind === "month") {
      return row.ref.startsWith(`#${row.account}-`);
    }
    const n = t.offset + i + 1;
    if (!cycle) {
      return row.ref === `L${n}`;
    }
    return correctStep(t, i);
  });
}
export const reviewTimelineSchema = timeline.refine(
  (t) =>
    t.items.length === Math.min(timelinePageSize, t.count - t.offset) &&
    new Set(t.items.map((r) => r.ref)).size === t.items.length &&
    (!t.selected || t.items.some((r) => r.ref === t.selected)) &&
    correctOrder(t)
);

type Scope = Extract<ReviewScope, { kind: "ths" }>;
function monthlyCycle(t: ReviewTimeline, s: Scope) {
  if (
    s.view !== "cleared" ||
    !s.account ||
    s.cycle?.versions.at(-1) !== s.revision ||
    s.period ||
    s.comparison ||
    s.entry ||
    s.position ||
    s.choices ||
    s.clearChoices
  ) {
    return false;
  }
  return t.items.every((r) => {
    const month = r.date.slice(0, 7);
    return month < s.month
      ? s.cycle && s.cycle.versions.length > 1
      : month === s.month && r.account === s.account;
  });
}
function matchesCycle(t: ReviewTimeline, s: Scope) {
  const w = s.windowRows;
  const replay = w?.replay ?? s.cycle;
  if (!replay || (w ? !w.replay || s.cycle : !monthlyCycle(t, s))) {
    return false;
  }
  return (
    t.offset === (w?.replay?.offset ?? s.offset ?? 0) &&
    t.selected === (replay.step ? `T${replay.step}` : undefined)
  );
}
function matchesWindow(t: ReviewTimeline, s: Scope) {
  const w = s.windowRows;
  if (
    w?.kind !== "trades" ||
    w.replay ||
    s.cycle ||
    w.offset !== t.offset ||
    w.choices.length !== t.items.length
  ) {
    return false;
  }
  if (t.selected !== (w.selected ? `L${w.selected}` : undefined)) {
    return false;
  }
  return t.items.every((row, i) => {
    const period =
      row.side === "period" ? s.period : s.comparison?.[row.side ?? "earlier"];
    return (
      !!period &&
      (!w.side || w.side === row.side) &&
      row.date >= period.start &&
      row.date <= period.end &&
      (!w.date || w.date === row.date) &&
      row.ref === `L${w.choices[i]}`
    );
  });
}
function matchesMonth(t: ReviewTimeline, s: Scope) {
  const page = s.timelineOrigin ?? s;
  const selected = s.entry ? `#${s.account}-${s.entry}` : undefined;
  return (
    s.view === "trades" &&
    !(s.cycle || s.windowRows || s.comparison || s.period) &&
    t.selected === selected &&
    t.offset === page.offset &&
    page.choices?.length === t.items.length &&
    t.items.every(
      (r, i) =>
        r.ref === page.choices?.[i] &&
        r.date.slice(0, 7) === s.month &&
        (!page.account || r.account === page.account)
    )
  );
}
export function belongsToTimeline(input: {
  timeline?: ReviewTimeline | undefined;
  review?: ReviewScope | undefined;
  charts?: unknown;
  calendars?: unknown;
  curves?: unknown;
  allocationChart?: unknown;
  draftId?: unknown;
}) {
  const { timeline: t, review } = input;
  if (!t) {
    return true;
  }
  if (
    review?.kind !== "ths" ||
    input.charts ||
    input.calendars ||
    input.curves ||
    input.allocationChart ||
    input.draftId
  ) {
    return false;
  }
  if (t.kind === "cycle") {
    return matchesCycle(t, review);
  }
  return t.kind === "window"
    ? matchesWindow(t, review)
    : matchesMonth(t, review);
}
