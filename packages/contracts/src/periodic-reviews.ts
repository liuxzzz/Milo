import { z } from "zod";
import { watchStatusSchema } from "./holding-watch.js";
import { thsMonthKey } from "./ths-history.js";

const instant = z.iso.datetime();
const count = z.int().nonnegative();
const ordinal = z.int().positive();
const date = z.iso.date();
const alertMode = z.enum(["all", "deviations"]);
export const periodicCadenceSchema = z.enum(["daily", "weekly", "monthly"]);
export type PeriodicCadence = z.infer<typeof periodicCadenceSchema>;

const settings = {
  cadence: periodicCadenceSchema,
  alertMode,
  enabled: z.boolean(),
};
export const savePeriodicPlanSchema = z.strictObject({
  ...settings,
  expectedRevision: z.uuid().nullable(),
});
export type SavePeriodicPlan = z.infer<typeof savePeriodicPlanSchema>;
export const periodicPlanSchema = z
  .strictObject({
    ...settings,
    revision: z.uuid(),
    nextDueAt: instant.nullable(),
  })
  .refine((row) => row.enabled === (row.nextDueAt !== null));
export type PeriodicPlan = z.infer<typeof periodicPlanSchema>;

const amount = z
  .string()
  .max(100)
  .regex(/^-?\d+\.\d{2}$/u);
const contribution = z.strictObject({
  label: z.string().trim().min(1).max(600),
  amount,
});
const periodicAccount = z.strictObject({
  number: ordinal,
  kind: z.enum(["stock", "fund"]),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/u)
    .nullable(),
  days: count.max(31),
  profit: amount.nullable(),
  difference: amount.nullable(),
  reconciled: z.boolean(),
  gain: contribution.nullable(),
  loss: contribution.nullable(),
  note: z.string().max(1200),
});
const example = z
  .strictObject({
    number: ordinal,
    kind: z.enum(["both", "day", "month"]),
    date: z.union([date, thsMonthKey]),
    count: ordinal,
    limit: ordinal.nullable(),
    account: ordinal.nullable(),
  })
  .refine(
    (row) =>
      (row.kind === "month") === (row.date.length === 7) &&
      (row.kind === "both"
        ? row.account !== null && row.limit === null && row.count >= 2
        : row.account === null && row.limit !== null && row.count > row.limit)
  );
const habits = z
  .strictObject({
    buys: count,
    sells: count,
    activeDays: count.max(31),
    peak: z.strictObject({ date, count: ordinal }).nullable(),
    repeated: count,
    both: count,
    excluded: count,
    checked: count,
    skipped: count,
    deviations: count,
    examples: z.array(example).max(6),
  })
  .refine((h) => {
    const total = h.buys + h.sells;
    return (
      (total === 0) === (h.activeDays === 0) &&
      h.activeDays <= total &&
      (h.peak === null ? !total : h.peak.count <= total) &&
      h.both <= Math.min(h.buys, h.sells) &&
      h.repeated * 2 <= total &&
      (!h.deviations || (h.checked > 0 && h.examples.length > 0)) &&
      (!h.examples.length || h.deviations > 0)
    );
  });
const source = z
  .strictObject({
    month: thsMonthKey,
    through: date,
    revision: z.uuid(),
    importedAt: instant,
  })
  .refine((s) => s.through.startsWith(s.month));
export const periodicDigestSchema = z
  .strictObject({
    sources: z.array(source).min(1).max(2),
    profileRevision: z.uuid().nullable(),
    accounts: z.array(periodicAccount).min(1),
    habits: habits.nullable(),
    warnings: z.array(z.string().min(1).max(1200)),
  })
  .refine(
    (v) =>
      v.accounts.every((a, i) => a.number === i + 1) &&
      (v.profileRevision !== null || !v.habits?.checked)
  );
export type PeriodicDigest = z.infer<typeof periodicDigestSchema>;

export const periodicBodySchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("missing"),
    months: z.array(thsMonthKey).min(1).max(2),
  }),
  z.strictObject({ kind: z.literal("ready"), report: periodicDigestSchema }),
]);
export type PeriodicBody = z.infer<typeof periodicBodySchema>;

export const readPeriodicEditionSchema = z.strictObject({
  id: z.uuid(),
  revision: z.uuid(),
});
export type ReadPeriodicEdition = z.infer<typeof readPeriodicEditionSchema>;

const edition = readPeriodicEditionSchema.extend({
  cadence: periodicCadenceSchema,
  start: date,
  end: date,
  createdAt: instant,
  updatedAt: instant,
  readAt: instant.nullable(),
  alert: z.boolean(),
  body: periodicBodySchema,
});
function coversEdition({ start, end, body }: z.infer<typeof edition>) {
  const first = start.slice(0, 7);
  const last = end.slice(0, 7);
  const months = first === last ? [first] : [first, last];
  if (body.kind === "missing") {
    return (
      new Set(body.months).size === body.months.length &&
      body.months.every((m) => months.includes(m))
    );
  }
  const { sources, habits: h } = body.report;
  return (
    sources.length === months.length &&
    sources.every(
      (s, i) =>
        s.month === months[i] &&
        (s.month === last
          ? s.through >= end
          : new Date(Date.parse(s.through) + 86_400_000).getUTCDate() === 1)
    ) &&
    (!h?.peak || (h.peak.date >= start && h.peak.date <= end)) &&
    !h?.examples.some((v) =>
      v.kind === "month"
        ? !months.includes(v.date)
        : v.date < start || v.date > end
    )
  );
}
export const periodicEditionSchema = edition.refine((v) => {
  if (v.start > v.end) {
    return false;
  }
  if (v.cadence === "daily") {
    if (v.start !== v.end || !coversEdition(v)) {
      return false;
    }
    return (
      v.body.kind === "missing" ||
      (v.body.report.accounts.every((a) => a.days <= 1) &&
        (v.body.report.habits?.activeDays ?? 0) <= 1)
    );
  }
  const next = new Date(Date.parse(v.end) + 86_400_000);
  const aligned =
    v.cadence === "weekly"
      ? next.getUTCDay() === 1 &&
        next.getTime() - Date.parse(v.start) === 7 * 86_400_000
      : next.getUTCDate() === 1 && v.start === `${v.end.slice(0, 7)}-01`;
  return aligned && coversEdition(v);
});
export type PeriodicEdition = z.infer<typeof periodicEditionSchema>;
export const periodicUnreadSchema = z.strictObject({ unread: count });
export const periodicInboxSchema = periodicUnreadSchema
  .extend({
    watch: watchStatusSchema.optional(),
    plans: z
      .array(periodicPlanSchema)
      .max(periodicCadenceSchema.options.length),
    items: z.array(periodicEditionSchema).max(8),
    before: z.uuid().nullable(),
  })
  .refine(
    ({ items, plans, before, unread, watch }) =>
      unread >= (watch?.unread ?? 0) &&
      new Set(plans.map((p) => p.cadence)).size === plans.length &&
      new Set(items.map((i) => i.id)).size === items.length &&
      (!before || before === items.at(-1)?.id)
  );
export type PeriodicInbox = z.infer<typeof periodicInboxSchema>;
