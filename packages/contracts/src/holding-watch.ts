import { z } from "zod";

const instant = z.iso.datetime();
const count = z.int().nonnegative();
const revision = z.uuid();
const date = z.union([z.iso.date(), instant]);
const code = z.string().trim().min(1).max(160);
const currency = z.string().regex(/^[A-Z]{3}$/u);
const positive = z
  .string()
  .max(96)
  .regex(/^(?:[1-9]\d*(?:\.\d+)?|0\.\d*[1-9]\d*)(?:e[+-]?\d{1,4})?$/u);
const percent = z
  .string()
  .max(2300)
  .regex(/^(?:[1-9]\d?|100|0)(?:\.\d+)?(?:e-\d{1,4})?$/u);
const source = z.enum(["ths", "csv"]);
export const changeExampleLimit = 8;
export const crossingExampleLimit = 4;
const change = z
  .strictObject({
    account: count.positive(),
    symbol: code,
    name: code.nullable(),
    currency: currency.nullable(),
    before: positive.nullable(),
    after: positive.nullable(),
    from: date,
    to: date,
  })
  .refine((r) => r.before !== r.after);
const crossing = z.strictObject({
  symbol: code,
  name: code.nullable(),
  fund: z.boolean(),
  currency,
  before: percent,
  after: percent,
  limit: positive,
});
export type HoldingChange = z.infer<typeof change>;
export type HoldingCrossing = z.infer<typeof crossing>;
export const watchCheckSchema = z
  .strictObject({
    status: z.enum(["compared", "source", "directory", "evidence", "baseline"]),
    compared: count,
    skipped: count,
    limit: z.enum(["none", "unavailable", "checked"]),
    changes: count,
    crossings: count,
  })
  .refine((c) => {
    if (c.status !== "compared") {
      return (
        c.compared === 0 &&
        c.changes === 0 &&
        c.crossings === 0 &&
        c.limit !== "checked"
      );
    }
    return c.compared > 0 && (!c.crossings || c.limit === "checked");
  });
export type WatchCheck = z.infer<typeof watchCheckSchema>;
export const holdingWatchResultSchema = z
  .strictObject({
    check: watchCheckSchema,
    changes: z.array(change).max(changeExampleLimit),
    crossings: z.array(crossing).max(crossingExampleLimit),
  })
  .refine(
    (r) =>
      r.changes.length === Math.min(r.check.changes, changeExampleLimit) &&
      r.crossings.length === Math.min(r.check.crossings, crossingExampleLimit)
  );
export type HoldingWatchResult = z.infer<typeof holdingWatchResultSchema>;
export const watchStatusSchema = z
  .strictObject({
    enabled: z.boolean(),
    revision: revision.nullable(),
    through: instant.nullable(),
    last: watchCheckSchema.nullable(),
    pending: z.boolean(),
    unread: count,
  })
  .refine(
    (s) =>
      (s.revision !== null || !(s.enabled || s.unread)) &&
      (s.enabled || !(s.pending || s.last || s.through)) &&
      (!s.last || s.through !== null)
  );
export type WatchStatus = z.infer<typeof watchStatusSchema>;
export const changeWatchSchema = z.strictObject({
  expectedRevision: revision.nullable(),
  enabled: z.boolean(),
  confirm: z.literal(true),
});
export type ChangeWatch = z.infer<typeof changeWatchSchema>;
export const readHoldingAlertSchema = z.strictObject({ id: z.uuid() });
export const holdingAlertSchema = z
  .strictObject({
    id: z.uuid(),
    readAt: instant.nullable(),
    source,
    previous: instant,
    current: instant,
    result: holdingWatchResultSchema,
  })
  .refine(
    (r) =>
      Date.parse(r.previous) < Date.parse(r.current) &&
      r.result.check.changes + r.result.check.crossings > 0 &&
      (!r.result.crossings.length || r.source === "ths")
  );
export type HoldingAlert = z.infer<typeof holdingAlertSchema>;
export const holdingInboxSchema = z
  .strictObject({
    watch: watchStatusSchema,
    items: z.array(holdingAlertSchema).max(6),
    before: z.uuid().nullable(),
  })
  .refine(
    (r) =>
      new Set(r.items.map((i) => i.id)).size === r.items.length &&
      r.items.every(
        (i, n) =>
          !n ||
          Date.parse(i.current) < Date.parse(r.items[n - 1]?.current ?? "")
      ) &&
      r.items.filter((i) => !i.readAt).length <= r.watch.unread &&
      (!r.before || r.before === r.items.at(-1)?.id)
  );
export type HoldingInbox = z.infer<typeof holdingInboxSchema>;
