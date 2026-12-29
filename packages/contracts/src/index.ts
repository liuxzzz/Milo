import { z } from "zod";

export const ledgerHoldingSchema = z.object({
  symbol: z.string().min(1),
  name: z.string().nullable(),
  quantity: z.string().nullable(),
  marketValue: z.string().nullable(),
  costBasis: z.string().optional(),
  // Quoted per-unit cost from the ledger. Never use it as a total cost.
  costPrice: z.string().optional(),
  currency: z.string().nullable(),
});

export const ledgerAccountSchema = z.object({
  externalId: z.string().min(1),
  name: z.string().min(1),
  currency: z.string().nullable(),
  // Provider-reported stock account assets, distinct from securities market value.
  totalAsset: z
    .string()
    .max(80)
    .regex(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d{1,3})?$/iu)
    .optional(),
  holdings: z.array(ledgerHoldingSchema),
  holdingsImported: z.boolean(),
  sourceAsOf: z.string().nullable(),
});

export const ledgerAccountListSchema = z.object({
  accounts: z.array(ledgerAccountSchema),
  importedAt: z.iso.datetime().nullable(),
  source: z.enum(["csv", "ths"]).optional(),
});

export const ledgerStatusSchema = z.strictObject({
  authorized: z.boolean(),
  source: z.enum(["csv", "ths"]).nullable(),
  importedAt: z.iso.datetime().nullable(),
  holdingCount: z.int().nonnegative(),
});

// Only fixed reason codes can leave an unsuccessful read of the remote ledger.
export const ledgerImportReasonSchema = z.enum([
  "account_mismatch",
  "position_mismatch",
  "period_mismatch",
  "currency_mismatch",
  "incomplete",
  "pagination",
  "invalid_data",
  "rate_limited",
  "timeout",
  "unavailable",
]);
export type LedgerImportReason = z.infer<typeof ledgerImportReasonSchema>;
export const ledgerSyncFailureSchema = z.object({
  error: z.discriminatedUnion("code", [
    z.object({
      code: z.literal("ledger_import_failed"),
      reason: ledgerImportReasonSchema,
    }),
    z.object({ code: z.literal("ledger_auth_unavailable") }),
  ]),
});

export type LedgerAccount = z.infer<typeof ledgerAccountSchema>;
export type LedgerHolding = z.infer<typeof ledgerHoldingSchema>;
export type LedgerAccountList = z.infer<typeof ledgerAccountListSchema>;
export type LedgerStatus = z.infer<typeof ledgerStatusSchema>;

export {
  type AllocationChart,
  allocationChartSchema,
  allocationPageSize,
  allocationTargetSchema,
} from "./allocation.js";
export {
  type ChatFiling,
  type ChatRequest,
  type ChatResponse,
  chatBodyLimit,
  chatFilingSchema,
  chatRequestIdHeader,
  chatRequestIdSchema,
  chatRequestSchema,
  chatResponseSchema,
} from "./chat.js";
export * from "./conversations.js";
export { filingCitations } from "./filing-citations.js";
export {
  type FilingInboxCursor,
  type FilingInboxEntry,
  type FilingInboxPage,
  type FilingInboxScope,
  filingAnnouncementReceiptSchema,
  filingInboxCursorSchema,
  filingInboxCursorTokenSchema,
  filingInboxPageSchema,
  filingInboxScopeSchema,
  type SetFilingRead,
  setFilingReadSchema,
} from "./filing-inbox.js";
export {
  type HoldingFilingQuery,
  type HoldingFilingRecords,
  type HoldingFilings,
  holdingFilingPageSize,
  holdingFilingsSchema,
} from "./holding-filings.js";
export * from "./holding-watch.js";
export {
  filingPreferences,
  type InvestmentPreferences,
  type InvestmentProfileSnapshot,
  investmentPreferencesSchema,
  investmentProfileSchema,
  investmentRules,
  type ProfileCheck,
  profileCheckRequestSchema,
  profileCheckSchema,
  replaceFilingPreferences,
  type SaveInvestmentProfile,
  saveInvestmentProfileSchema,
} from "./investment-profile.js";
export {
  type IssuerKey,
  type IssuerThesis,
  type IssuerThesisDirectory,
  type IssuerThesisHistory,
  issuerKeySchema,
  issuerThesisDirectoryCursorSchema,
  issuerThesisDirectorySchema,
  issuerThesisHistorySchema,
  issuerThesisResponseSchema,
  issuerThesisSchema,
  type SaveIssuerThesis,
  saveIssuerThesisSchema,
} from "./issuer-thesis.js";
export * from "./ledger-csv.js";
export { parseLedgerTime } from "./ledger-time.js";
export {
  type CreateFilingDecision,
  type CreateMandate,
  createFilingDecisionSchema,
  createMandateSchema,
  enabledMandateSources,
  type FilingDecision,
  type FilingEvidence,
  type FilingFollowUp,
  type FilingSource,
  filingDecisionResponseSchema,
  filingDecisionSchema,
  filingDecisionTimelineSchema,
  filingEvidenceSchema,
  filingFollowUpSchema,
  filingIdentifierSchema,
  filingSourceSchema,
  isSecConfigured,
  type Mandate,
  type MandateAction,
  mandateActionSchema,
  mandateIdSchema,
  mandateListSchema,
  mandateQuestionHeaders,
  mandateResponseSchema,
  mandateSchema,
  type PatchMandate,
  patchMandateSchema,
  type RetryMandateCheck,
  type ReviewContext,
  type ReviseMandateQuestion,
  retryMandateCheckSchema,
  reviewContextSchema,
  reviseMandateQuestionSchema,
  type StoredFilingEvidence,
  smicFilingEvidenceSchema,
  storedFilingEvidenceSchema,
} from "./mandates.js";
export * from "./model.js";
export * from "./periodic-reviews.js";
export * from "./review.js";
export {
  type ReviewCalendars,
  reviewCalendarsSchema,
} from "./review-calendars.js";
export {
  type ReviewClosures,
  reviewClosuresSchema,
} from "./review-closures.js";
export { type ReviewCurves, reviewCurvesSchema } from "./review-curves.js";
export {
  drawdownPageSize,
  type ReviewDrawdownDays,
  reviewDrawdownDaysSchema,
} from "./review-drawdown-days.js";
export {
  type HabitEntry,
  type HabitItem,
  habitPageSize,
  type ReviewHabits,
  reviewHabitsSchema,
  type TimingStatus,
} from "./review-habits.js";
export * from "./review-investigation.js";
export {
  positionPageSize,
  positionStepLimit,
  type ReviewPositionChart,
  reviewPositionChartSchema,
} from "./review-position-chart.js";
export {
  type ReviewTimeline,
  reviewTimelineSchema,
  timelinePageSize,
} from "./review-timeline.js";
export * from "./ths-history.js";
export * from "./ths-hold.js";
export * from "./ths-redemption.js";
export * from "./trade-prices.js";
export * from "./trades.js";
