import { z } from "zod";
import { ledgerImportReasonSchema } from "./ledger-issues.js";
import { thsMonthKey } from "./ths-history.js";

export const historySyncLimit = 13;
const day = z.iso.date();
const id = z.uuid();
const instant = z.iso.datetime();
const monthKey = thsMonthKey.refine((m) => !m.startsWith("0000-"));
const entry = z
  .strictObject({
    month: monthKey,
    through: day,
    stored: z.strictObject({ revision: id, through: day }).nullable(),
  })
  .refine(
    (v) =>
      v.through.startsWith(v.month) &&
      (!v.stored ||
        (v.stored.through.startsWith(v.month) && v.stored.through <= v.through))
  );
export const historySelectionSchema = z
  .strictObject({ first: monthKey, last: monthKey })
  .refine(({ first, last }) => first <= last);
export type HistorySelection = z.infer<typeof historySelectionSchema>;
export const historyPlanSchema = z
  .strictObject({
    first: monthKey,
    last: monthKey,
    entries: z.array(entry).min(1).max(historySyncLimit),
  })
  .refine(({ first, last, entries }) => {
    if (!monthKey.safeParse(first).success) {
      return false;
    }
    const previous = new Date(`${first}-01T00:00:00Z`);
    return (
      entries.at(-1)?.month === last &&
      entries.every((row, i) => {
        const next = previous.toISOString().slice(0, 7);
        previous.setUTCMonth(previous.getUTCMonth() + 1, 1);
        return (
          next === row.month &&
          (i === entries.length - 1 ||
            new Date(Date.parse(row.through) + 86_400_000).getUTCDate() === 1)
        );
      })
    );
  });
export type HistoryPlan = z.infer<typeof historyPlanSchema>;
export function historyGaps(plan: HistoryPlan) {
  return plan.entries.filter((v) => v.stored?.through !== v.through);
}
const needsSync = historyPlanSchema.refine((v) => historyGaps(v).length > 0);
export const startHistorySyncSchema = z.strictObject({
  expectedId: id.nullable(),
  confirm: z.literal(true),
  plan: needsSync,
});
export const stopHistorySyncSchema = z.strictObject({
  id,
  confirm: z.literal(true),
});
export const historyStepSchema = z.strictObject({ id });
export type StartHistorySync = z.infer<typeof startHistorySyncSchema>;
export const historyFailureSchema = z.union([
  ledgerImportReasonSchema,
  z.enum(["authorization", "changed", "interrupted"]),
]);
export type HistoryFailure = z.infer<typeof historyFailureSchema>;
export const historyJobSchema = z
  .strictObject({
    id,
    plan: needsSync,
    status: z.enum(["waiting", "running", "stopped", "failed", "completed"]),
    completed: z.int().nonnegative().max(historySyncLimit),
    failure: historyFailureSchema.nullable(),
    startedAt: instant,
    nextAt: instant.nullable(),
  })
  .refine((job) => {
    const remaining = historyGaps(job.plan).length - job.completed;
    const active = job.status === "waiting" || job.status === "running";
    return (
      remaining >= 0 &&
      (job.status === "completed") === (remaining === 0) &&
      (job.status === "failed") === (job.failure !== null) &&
      active === (job.nextAt !== null)
    );
  });
export type HistoryJob = z.infer<typeof historyJobSchema>;
export const historyProgressSchema = z.strictObject({
  job: historyJobSchema.nullable(),
  today: day,
  plan: historyPlanSchema.nullable(),
});
export type HistoryProgress = z.infer<typeof historyProgressSchema>;
