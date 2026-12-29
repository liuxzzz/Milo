import { z } from "zod";

const profileText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((text) => !text.includes("\u0000"));
// Legacy profiles contain only horizon and criteria. New preferences are
// single statements, never executable trading or filing instructions.
const lineBreak = /[\r\n\v\f\u0085\u2028\u2029]/u;
const singlePreference = z
  .string()
  .refine((value) => !lineBreak.test(value))
  .pipe(profileText(240).refine((value) => value.length > 0));
export const investmentPreferencesSchema = z
  .strictObject({
    horizon: profileText(240),
    criteria: profileText(2000),
    goal: singlePreference.optional(),
    riskPreference: singlePreference.optional(),
  })
  .refine(({ horizon, criteria, goal, riskPreference }) =>
    Boolean(horizon || criteria || goal || riskPreference)
  );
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

// Only the original research fields may travel with a filing request.
export function filingPreferences(profile: InvestmentPreferences | null) {
  if (!(profile && (profile.horizon || profile.criteria))) {
    return null;
  }
  return { horizon: profile.horizon, criteria: profile.criteria };
}

// The legacy mandate editor owns only these two fields. Clearing them
// must not delete independent personal memories in the same JSON row.
export function replaceFilingPreferences(
  profile: InvestmentPreferences | null,
  research: ReturnType<typeof filingPreferences>
): InvestmentPreferences | null {
  const updated = {
    ...profile,
    horizon: research?.horizon ?? "",
    criteria: research?.criteria ?? "",
  };
  return updated.horizon ||
    updated.criteria ||
    updated.goal ||
    updated.riskPreference
    ? updated
    : null;
}

// Keep the same numbering in the editor and in revision-bound checks.
// Older clients stored multiple principles together in the criteria field.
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
