import { z } from "zod";
import { matchesThsTradeOperation } from "./ths-history.js";
import { isFundRedemption } from "./ths-redemption.js";
import type { ReviewScope } from "./trades.js";

export const timelinePageSize = 6;
const index = z.int().positive();
const decimal = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/iu;
const numeric = z.string().regex(decimal);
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
    holdCurrencyConflict: z.literal(true).optional(),
    cycleNumber: index.optional(),
    phase: z.enum(["建仓", "加仓", "减仓", "清仓"]).optional(),
    before: derived.optional(),
    after: derived.optional(),
    basis: derived.optional(),
    realized: derived.optional(),
  })
  .refine((r) => {
    if (!r.phase) {
      return !(r.before || r.after || r.basis || r.realized || r.cycleNumber);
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
  cycleCount: z.int().min(2).optional(),
  selected: reference.optional(),
  redemptionBlocked: z.literal(true).optional(),
  items: z.array(item).min(1).max(timelinePageSize),
});
export type ReviewTimeline = z.infer<typeof timeline>;
type Step = ReviewTimeline["items"][number];

// The source quantity has at most 80 characters and the quantity trace
// limits exponents to ±144. A fixed scale keeps small residuals exact.
function units(raw: string | null | undefined) {
  if (!raw || raw.length > 512 || raw.startsWith("-") || !decimal.test(raw)) {
    return;
  }
  const [mantissa = "", exponent = "0"] = raw.toLowerCase().split("e");
  const power = Number(exponent);
  if (Math.abs(power) > 144) {
    return;
  }
  const [whole = "", fraction = ""] = mantissa.split(".");
  const pad = 224 + power - fraction.length;
  if (pad >= 0) {
    return BigInt(whole + fraction + "0".repeat(pad));
  }
}

function verifiedMovement(row: Step) {
  const before = units(row.before);
  const after = units(row.after);
  const quantity = units(row.quantity);
  if (before === undefined || after === undefined || !quantity || !row.phase) {
    return false;
  }
  const buy = row.phase === "建仓" || row.phase === "加仓";
  return (
    (before === 0n) === (row.phase === "建仓") &&
    (after === 0n) === (row.phase === "清仓") &&
    after === (buy ? before + quantity : before - quantity)
  );
}

function validCycleNumber(t: ReviewTimeline, row: Step, n: number) {
  const { cycleCount, count } = t;
  const { cycleNumber, phase } = row;
  if (!(cycleNumber && cycleCount) || cycleNumber > cycleCount) {
    return false;
  }
  const open = phase === "建仓";
  const close = phase === "清仓";
  // Even on an interior page there must be room for an opening and a
  // closing in every other cycle, and for this cycle's hidden endpoints.
  return (
    (cycleNumber === 1 && open) === (n === 1) &&
    (cycleNumber === cycleCount && close) === (n === count) &&
    n - 1 >= (cycleNumber - 1) * 2 + Number(!open) &&
    count - n >= (cycleCount - cycleNumber) * 2 + Number(!close)
  );
}

function followsCycle(prior: Step, row: Step) {
  return (
    prior.date < row.date &&
    prior.after === row.before &&
    prior.currency === row.currency &&
    (prior.date.slice(0, 7) !== row.date.slice(0, 7) ||
      prior.account === row.account) &&
    prior.cycleNumber !== undefined &&
    row.cycleNumber === prior.cycleNumber + Number(prior.phase === "清仓")
  );
}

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
  if (t.cycleCount !== undefined) {
    return (
      verifiedMovement(row) &&
      validCycleNumber(t, row, n) &&
      (!prior || followsCycle(prior, row))
    );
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
  if (
    t.cycleCount !== undefined &&
    (!cycle || t.cycleCount > t.count / 2 || t.count > 999_999_999)
  ) {
    return false;
  }

  return t.items.every((row, i) => {
    if ((row.cycleNumber === undefined) !== (t.cycleCount === undefined)) {
      return false;
    }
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
    (!t.redemptionBlocked ||
      t.items.some(
        (r) =>
          r.ref === t.selected &&
          r.book === "fund" &&
          isFundRedemption(r.operation)
      )) &&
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
  const drill = s.closures?.replay;
  const replay = drill ?? w?.replay ?? s.cycle;
  if (!replay || (!drill && (w ? !w.replay || s.cycle : !monthlyCycle(t, s)))) {
    return false;
  }
  if (s.closures && !matchesClosureRows(t, s.closures)) {
    return false;
  }
  const selectedCycle = replay.cycleNumber;
  if (
    selectedCycle !== undefined &&
    !t.items.some(
      (row) =>
        row.cycleNumber === selectedCycle &&
        (!t.selected || t.selected === row.ref)
    )
  ) {
    return false;
  }
  return (
    t.offset === (drill?.offset ?? w?.replay?.offset ?? s.offset ?? 0) &&
    t.selected === (replay.step ? `T${replay.step}` : undefined)
  );
}

function matchesClosureRows(
  t: ReviewTimeline,
  scope: NonNullable<Scope["closures"]>
) {
  const { history, replay, selected } = scope;
  if (!(selected && replay)) {
    return false;
  }
  // The complete source can also contain later cycles beyond the selected cutoff.
  return t.items.every((row) => {
    const month = row.date.slice(0, 7);
    return (
      row.date >= history.start &&
      row.date <= history.end &&
      (month < replay.month ||
        (month === replay.month && row.account === replay.account))
    );
  });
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
        (!page.tradeDay ||
          (r.date === page.tradeDay.date &&
            (!page.asset || page.asset === r.book) &&
            // A label can include the account alias. Only the pinned source
            // has the raw operation in this case.
            (r.operation === "含敏感信息，已隐藏" ||
              matchesThsTradeOperation(
                r.operation,
                page.tradeDay.operation
              )))) &&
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
  const hold = review?.kind === "ths" && review.hold;
  if (hold) {
    const row = t?.items.find((candidate) => candidate.ref === hold.ref);
    if (
      t?.selected !== hold.ref ||
      row?.book !== "stock" ||
      row.account !== hold.account ||
      row.date !== hold.soldOn ||
      row.holdCurrencyConflict ||
      !matchesThsTradeOperation(row.operation, "卖出")
    ) {
      return false;
    }
  }
  const receipt = review?.kind === "ths" && review.redemption;
  if (receipt) {
    const row = t?.items.find((candidate) => candidate.ref === receipt.ref);
    if (
      t?.selected !== receipt.ref ||
      t.redemptionBlocked ||
      row?.book !== "fund" ||
      !isFundRedemption(row.operation) ||
      row.date !== ("date" in receipt ? receipt.date : receipt.history.end) ||
      row.account !== receipt.account
    ) {
      return false;
    }
  }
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
