import { z } from "zod";
import { reviewPeriodSchema, thsMonthKey } from "./ths-history.js";
import type { ReviewScope } from "./trades.js";

export const habitPageSize = 6;
const ordinal = z.int().positive();
const count = z.int().nonnegative();
const offset = count.multipleOf(habitPageSize);
const view = z.enum([
  "days",
  "repeated",
  "both",
  "deviations",
  "style",
  "timing",
]);
const account = ordinal.optional();
const priceRevision = z.uuid().nullable().optional();
const page = { count, offset };
const selection = { group: ordinal, selected: ordinal.optional() };

function visible(number: number, p: { offset: number; count: number }) {
  return (
    number > p.offset && number <= Math.min(p.offset + habitPageSize, p.count)
  );
}

function validOffset(p: { count: number; offset: number }) {
  return p.offset === 0 || p.offset < p.count;
}

function monthIndex(month: string) {
  return Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7));
}

// G and E refer to pages in this result only. The client never supplies
// instructions, trades, profile contents or thresholds to the next check.
export const habitScopeSchema = z
  .strictObject({
    kind: z.literal("habits"),
    month: thsMonthKey,
    revision: z.uuid(),
    profileRevision: z.uuid().nullable(),
    priceRevision,
    period: reviewPeriodSchema,
    view,
    account,
    ...page,
    evidence: z
      .strictObject({ ...selection, ...page })
      .refine(
        (v) =>
          v.count > 0 &&
          validOffset(v) &&
          (!v.selected || visible(v.selected, v))
      )
      .optional(),
  })
  .refine((v) => {
    const index = monthIndex(v.month) - monthIndex(v.period.start);
    const version = v.period.versions[index];
    return (
      (version === undefined || version === v.revision) &&
      (v.view === "timing") === (v.priceRevision !== undefined) &&
      validOffset(v) &&
      (!v.evidence || visible(v.evidence.group, v))
    );
  });

const label = z.string().trim().min(1).max(600);
const timing = z.strictObject({
  date: z.iso.date(),
  account: ordinal,
  status: z.enum([
    "rise",
    "fall",
    "other",
    "mixed",
    "missing",
    "identity",
    "currency",
  ]),
});
export type TimingStatus = z.infer<typeof timing>["status"];
function validTimingGroup(g: {
  kind: string;
  days: number;
  buys: number;
  sells: number;
  breaches: number[];
  timing?: z.infer<typeof timing> | undefined;
}) {
  if (g.kind !== "timing") {
    return !g.timing;
  }
  if (!g.timing || g.days !== 1 || g.breaches.length) {
    return false;
  }
  const { status } = g.timing;
  if (status === "mixed") {
    return g.buys > 0 && g.sells > 0;
  }
  if (status === "rise") {
    return g.sells === 0;
  }
  if (status === "fall") {
    return g.buys === 0;
  }
  return g.buys === 0 || g.sells === 0 || status === "identity";
}
const group = z
  .strictObject({
    number: ordinal,
    kind: z.enum(["day", "month", "repeat", "both", "timing"]),
    timing: timing.optional(),
    title: label,
    buys: count,
    sells: count,
    days: ordinal,
    breaches: z
      .array(ordinal.max(2000))
      .max(2000)
      .refine((a) => new Set(a).size === a.length),
  })
  .refine(
    (g) =>
      validTimingGroup(g) &&
      g.days <= g.buys + g.sells &&
      (g.kind !== "day" || g.days === 1) &&
      (g.kind !== "both" || (g.days === 1 && g.buys > 0 && g.sells > 0)) &&
      (g.kind !== "repeat" || (g.days > 1 && !g.breaches.length))
  );
const entry = z.strictObject({
  number: ordinal,
  date: z.iso.date(),
  account: ordinal,
  sourceAccount: ordinal,
  entry: ordinal.max(10_000),
  name: label,
  operation: z.string().trim().min(1).max(256),
  side: z.enum(["buy", "sell"]),
});
export type HabitItem = z.infer<typeof group>;
export type HabitEntry = z.infer<typeof entry>;

function matchesPage(
  items: { number: number }[],
  p: { offset: number; count: number }
) {
  return (
    validOffset(p) &&
    items.length === Math.min(habitPageSize, p.count - p.offset) &&
    items.every((item, i) => item.number === p.offset + i + 1)
  );
}
const evidence = z
  .strictObject({
    ...page,
    ...selection,
    rows: z.array(entry).min(1).max(habitPageSize),
  })
  .refine(
    (e) =>
      matchesPage(e.rows, e) &&
      (!e.selected || visible(e.selected, e)) &&
      new Set(
        e.rows.map((r) =>
          [r.date.slice(0, 7), r.sourceAccount, r.entry].join("/")
        )
      ).size === e.rows.length
  );
const report = z.strictObject({
  start: z.iso.date(),
  end: z.iso.date(),
  priceRevision,
  account,
  view,
  ...page,
  total: count,
  buys: count,
  sells: count,
  excluded: count,
  activeDays: count,
  repeatCount: count,
  bothCount: count,
  deviationCount: count,
  groups: z.array(group).max(habitPageSize),
  evidence: evidence.optional(),
});
export type ReviewHabits = z.infer<typeof report>;
function validEvidence(r: ReviewHabits) {
  const e = r.evidence;
  if (!e) {
    return true;
  }
  const parent = r.groups.find((g) => g.number === e.group);
  if (!parent || e.count !== parent.buys + parent.sells) {
    return false;
  }
  const buys = e.rows.filter((row) => row.side === "buy").length;
  const dates = new Set(e.rows.map((row) => row.date));
  return (
    buys <= parent.buys &&
    e.rows.length - buys <= parent.sells &&
    dates.size <= parent.days &&
    dates.size + e.count - e.rows.length >= parent.days &&
    e.rows.every(
      (row, i) =>
        (r.view !== "style" || row.date.slice(0, 7) === parent.title) &&
        (!parent.timing ||
          (row.date === parent.timing.date &&
            row.account === parent.timing.account)) &&
        row.date >= r.start &&
        row.date <= r.end &&
        row.date <= (e.rows[i - 1]?.date ?? r.end) &&
        (!r.account || r.account === row.account) &&
        (!(parent.kind === "repeat" || parent.kind === "both") ||
          row.account === e.rows[0]?.account)
    )
  );
}
const kindFor = {
  days: "day",
  repeated: "repeat",
  both: "both",
  style: "month",
  timing: "timing",
} as const;

function validMonths(r: ReviewHabits) {
  if (r.view !== "style") {
    return true;
  }
  const first = r.start.slice(0, 7);
  const last = r.end.slice(0, 7);
  if (
    r.count >
      Math.min(r.activeDays, monthIndex(last) - monthIndex(first) + 1) ||
    (r.count === 0) !== (r.total === 0)
  ) {
    return false;
  }
  let before = "9999-13";
  let buys = 0;
  let sells = 0;
  let days = 0;
  for (const g of r.groups) {
    if (
      !thsMonthKey.safeParse(g.title).success ||
      g.title < first ||
      g.title > last ||
      g.title >= before
    ) {
      return false;
    }
    before = g.title;
    buys += g.buys;
    sells += g.sells;
    days += g.days;
  }
  const other = r.count - r.groups.length;
  if (!other) {
    return buys === r.buys && sells === r.sells && days === r.activeDays;
  }
  return (
    buys <= r.buys &&
    sells <= r.sells &&
    days + other <= r.activeDays &&
    r.total - buys - sells >= r.activeDays - days
  );
}
function validTiming(r: ReviewHabits) {
  if (r.view !== "timing") {
    return r.priceRevision === undefined;
  }
  if (r.priceRevision === undefined || r.count > r.total) {
    return false;
  }
  let buys = 0;
  let sells = 0;
  for (const g of r.groups) {
    const item = g.timing;
    if (
      !item ||
      item.date < r.start ||
      item.date > r.end ||
      (r.account && item.account !== r.account)
    ) {
      return false;
    }
    if (
      !r.priceRevision &&
      ["rise", "fall", "other", "currency"].includes(item.status)
    ) {
      return false;
    }
    buys += g.buys;
    sells += g.sells;
  }
  return (
    buys <= r.buys &&
    sells <= r.sells &&
    buys + sells + r.count - r.groups.length <= r.total
  );
}
export const reviewHabitsSchema = report.refine((r) => {
  const sizes = {
    style: r.count,
    timing: r.count,
    days: r.activeDays,
    repeated: r.repeatCount,
    both: r.bothCount,
    deviations: r.deviationCount,
  };
  return (
    r.start <= r.end &&
    r.total === r.buys + r.sells &&
    r.activeDays <= r.total &&
    (r.total === 0) === (r.activeDays === 0) &&
    r.activeDays <=
      (Date.parse(r.end) - Date.parse(r.start)) / 86_400_000 + 1 &&
    r.bothCount <= Math.min(r.buys, r.sells) &&
    r.repeatCount * 2 <= r.total &&
    (r.activeDays >= 2 || !r.repeatCount) &&
    r.deviationCount <= (r.account ? 0 : r.activeDays * 2) + r.bothCount &&
    r.groups.filter((g) => g.breaches.length).length <= r.deviationCount &&
    r.count === sizes[r.view] &&
    validMonths(r) &&
    validTiming(r) &&
    matchesPage(r.groups, r) &&
    r.groups.every(
      (g) =>
        g.buys <= r.buys &&
        g.sells <= r.sells &&
        g.days <= r.activeDays &&
        (!(r.account && g.breaches.length) || g.kind === "both") &&
        (r.view === "deviations"
          ? g.breaches.length > 0
          : g.kind === kindFor[r.view])
    ) &&
    validEvidence(r)
  );
});
export function belongsToHabits(input: {
  review?: ReviewScope | undefined;
  habits?: ReviewHabits | undefined;
  charts?: unknown;
  calendars?: unknown;
  curves?: unknown;
  timeline?: unknown;
  positionChart?: unknown;
  allocationChart?: unknown;
  holdingFilings?: unknown;
  draftId?: unknown;
}) {
  const { review: s, habits: r } = input;
  if (s?.kind !== "habits") {
    return !r;
  }
  if (
    !r ||
    input.charts ||
    input.calendars ||
    input.curves ||
    input.timeline ||
    input.positionChart ||
    input.allocationChart ||
    input.holdingFilings ||
    input.draftId
  ) {
    return false;
  }
  return (
    s.period.start === r.start &&
    s.period.end === r.end &&
    s.view === r.view &&
    s.priceRevision === r.priceRevision &&
    s.account === r.account &&
    s.offset === r.offset &&
    s.count === r.count &&
    s.evidence?.group === r.evidence?.group &&
    s.evidence?.offset === r.evidence?.offset &&
    s.evidence?.selected === r.evidence?.selected &&
    s.evidence?.count === r.evidence?.count &&
    !r.evidence?.rows.some(
      (row) => row.date.startsWith(s.month) && row.sourceAccount !== row.account
    ) &&
    (s.profileRevision !== null ||
      (!r.deviationCount && r.groups.every((g) => !g.breaches.length)))
  );
}
