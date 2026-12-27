import { z } from "zod";

const profileText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((text) => !text.includes("\u0000"));
export const investmentPreferencesSchema = z
  .strictObject({
    horizon: profileText(240),
    criteria: profileText(2000),
  })
  .refine(({ horizon, criteria }) => Boolean(horizon || criteria));
export const investmentProfileSchema = z.object({
  profile: investmentPreferencesSchema.nullable(),
  revision: z.uuid().nullable(),
});
export const saveInvestmentProfileSchema = z.strictObject({
  expectedRevision: z.uuid().nullable(),
  profile: investmentPreferencesSchema.nullable(),
});
export type InvestmentPreferences = z.infer<typeof investmentPreferencesSchema>;
export type InvestmentProfileSnapshot = z.infer<typeof investmentProfileSchema>;
export type SaveInvestmentProfile = z.infer<typeof saveInvestmentProfileSchema>;

// Keep the same numbering in the editor and in revision-bound checks.
// Older clients stored multiple principles together in the criteria field.
const lineBreak = /[\r\n\v\f\u0085\u2028\u2029]/u;
export function investmentRules(profile: InvestmentPreferences | null) {
  return (profile?.criteria ?? "")
    .split(lineBreak)
    .map((rule) => rule.trim())
    .filter(Boolean);
}

export const profileCheckRequestSchema = z.strictObject({
  expectedRevision: z.uuid(),
  number: z.int().positive().max(2000),
});
const percent = z
  .string()
  .max(2204)
  .regex(/^(?:100(?:\.0+)?|(?:0|[1-9]\d?)(?:\.\d+)?)$/u)
  .regex(/[1-9]/u);

// The largest weight can cross a threshold by less than Number.EPSILON.
function exceeds(weight: string, limit: string) {
  const [a, left = ""] = weight.split(".");
  const [b, right = ""] = limit.split(".");
  if (a !== b) {
    return Number(a) > Number(b);
  }
  return left.padEnd(right.length, "0") > right.padEnd(left.length, "0");
}
const checkedGroup = z
  .strictObject({
    currency: z.string().regex(/^(?:[A-Z]{3}|unknown)$/u),
    total: z.int().nonnegative(),
    over: z.int().nonnegative(),
    status: z.enum(["within", "over", "unknown"]),
    largest: z
      .strictObject({
        name: z.string().min(1).max(160).nullable(),
        symbol: z.string().min(1).max(160),
        weightPercent: percent,
      })
      .nullable(),
  })
  .refine((group) => {
    if (group.status === "unknown") {
      return !(group.largest || group.over);
    }
    return (
      group.currency !== "unknown" &&
      group.largest &&
      group.total > 0 &&
      group.over <= group.total &&
      (group.status === "over") === group.over > 0
    );
  });
export const profileCheckSchema = profileCheckRequestSchema
  .extend({
    importedAt: z.iso.datetime().nullable(),
    limit: percent.regex(/^\d+(?:\.\d{1,2})?$/u),
    groups: z.array(checkedGroup),
  })
  .refine(
    (result) =>
      (!result.groups.length || result.importedAt !== null) &&
      new Set(result.groups.map((group) => group.currency)).size ===
        result.groups.length &&
      result.groups.every(
        (group) =>
          !group.largest ||
          (group.status === "over") ===
            exceeds(group.largest.weightPercent, result.limit)
      )
  );
export type ProfileCheck = z.infer<typeof profileCheckSchema>;
