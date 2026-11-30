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
