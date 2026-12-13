import { z } from "zod";
import {
  secCik as cik,
  issuerThesisSchema,
  saveIssuerThesisSchema,
} from "./issuer-thesis.js";

import { watchMetricSchema, watchResultSchema } from "./review.js";

const cadence = z.enum(["daily", "weekly"]);
const status = z.enum(["active", "paused", "stopped"]);
const secArchive =
  /^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/\d+\/[\w./%-]+$/u;
export const filingSourceSchema = z.enum(["sec", "smic"]);
export type FilingSource = z.infer<typeof filingSourceSchema>;
export const mandateIdSchema = z.uuid();
export const mandateQuestionHeaders = {
  "X-Milo-Question-History": "1",
} as const;
const commonMandateFields = {
  requestId: mandateIdSchema,
  watchMetric: watchMetricSchema.optional(),
  initialRationale: saveIssuerThesisSchema.shape.rationale.optional(),
  question: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .refine((text) => !text.includes("\u0000")),
  cadence,
};
const secMandate = z.strictObject({
  ...commonMandateFields,
  source: z.literal("sec"),
  issuerId: cik,
});
const smicMandate = z.strictObject({
  ...commonMandateFields,
  source: z.literal("smic"),
  issuerId: z.literal("688981"),
});
const legacyMandate = z
  .strictObject({ ...commonMandateFields, cik })
  .transform(({ cik: issuerId, ...rest }) => ({
    ...rest,
    source: "sec" as const,
    issuerId,
  }));
export const createMandateSchema = z.union([
  secMandate,
  smicMandate,
  legacyMandate,
]);
export const mandateActionSchema = z.strictObject({
  action: z.enum(["pause", "resume", "stop"]),
});
const expectedNextCheckAt = z.iso
  .datetime()
  // PostgreSQL stores at most six fractional digits. A finer token would be rounded.
  .max(27)
  .refine((time) => !time.startsWith("0000"));
export const retryMandateCheckSchema = z.strictObject({
  action: z.literal("retry-check"),
  expectedNextCheckAt,
});
export type RetryMandateCheck = z.infer<typeof retryMandateCheckSchema>;
const questionRevision = z.int().positive();
export const reviseMandateQuestionSchema = z.strictObject({
  action: z.literal("revise-question"),
  requestId: commonMandateFields.requestId,
  expectedQuestionRevision: questionRevision,
  question: commonMandateFields.question,
});
export type ReviseMandateQuestion = z.infer<typeof reviseMandateQuestionSchema>;
export const patchMandateSchema = z.discriminatedUnion("action", [
  mandateActionSchema,
  retryMandateCheckSchema,
  reviseMandateQuestionSchema,
]);
export type PatchMandate = z.infer<typeof patchMandateSchema>;
export const filingEvidenceSchema = z.strictObject({
  accession: z.string().regex(/^\d{10}-\d{2}-\d{6}$/u),
  form: z.string().min(1).max(32),
  filedOn: z.iso.date(),
  title: z.string().min(1).max(512),
  url: z.string().max(2048).regex(secArchive),
  watch: watchResultSchema.optional(),
  summary: z.string().min(1).max(12_000),
});
const smicAccession = z.string().regex(/^smic-20\d{2}q[1-4]-[a-f0-9]{16}$/u);
const smicDocument = z
  .url()
  .max(2048)
  .refine((raw) => {
    if (!URL.canParse(raw)) {
      return false;
    }
    const url = new URL(raw);
    return (
      url.origin === "https://smic.cdn.shwebspace.com" &&
      !url.username &&
      !url.password &&
      !url.hash &&
      !url.search &&
      url.pathname.startsWith("/uploads/") &&
      url.pathname.toLowerCase().endsWith(".pdf")
    );
  });
export const smicFilingEvidenceSchema = filingEvidenceSchema.extend({
  source: z.literal("smic"),
  accession: smicAccession,
  url: smicDocument,
  form: z.literal("季度业绩公告"),
});
export const filingIdentifierSchema = z.union([
  filingEvidenceSchema.shape.accession,
  smicAccession,
]);
export const storedFilingEvidenceSchema = z.union([
  filingEvidenceSchema,
  smicFilingEvidenceSchema,
]);
export type StoredFilingEvidence = z.infer<typeof storedFilingEvidenceSchema>;
const assessment = z.enum(["keep", "revisit", "insufficient"]);
const decisionNote = z
  .string()
  .trim()
  .max(1000)
  .refine((text) => !text.includes("\u0000"));
export const createFilingDecisionSchema = z.strictObject({
  requestId: z.uuid(),
  assessment,
  note: decisionNote.default(""),
  followUpQuestion: decisionNote.optional(),
  expectedPriorDecisionId: z.uuid().nullable().optional(),
});
export const filingDecisionSchema = z.object({
  id: z.uuid(),
  assessment,
  note: decisionNote,
  followUpQuestion: decisionNote.default(""),
  createdAt: z.iso.datetime(),
});
export const reviewContextSchema = filingDecisionSchema
  .omit({ id: true })
  .extend({
    decisionId: z.uuid(),
    accession: filingIdentifierSchema,
    filedOn: z.iso.date(),
    title: filingEvidenceSchema.shape.title,
    url: z.union([
      filingEvidenceSchema.shape.url,
      smicFilingEvidenceSchema.shape.url,
    ]),
  });
export type ReviewContext = z.infer<typeof reviewContextSchema>;
const followUpSummary = z
  .string()
  .trim()
  .min(1)
  .max(12_000)
  .refine((text) => !text.includes("\u0000"));
export const filingFollowUpSchema = z.strictObject({
  accession: filingIdentifierSchema,
  summary: followUpSummary,
});
export type FilingFollowUp = z.infer<typeof filingFollowUpSchema>;
const findingContext = {
  questionAtReview: commonMandateFields.question.nullish(),
  thesisAtReview: issuerThesisSchema.nullable().default(null),
  priorDecision: reviewContextSchema.nullable().default(null),
  followUpSummary: followUpSummary.nullable().default(null),
};
const publishedFilingSchema = z.union([
  filingEvidenceSchema.extend(findingContext),
  smicFilingEvidenceSchema.extend(findingContext),
]);
const findingFields = {
  ...findingContext,
  latestDecision: filingDecisionSchema.nullable().default(null),
};
export const mandateFindingSchema = z.union([
  filingEvidenceSchema.extend(findingFields),
  smicFilingEvidenceSchema.extend(findingFields),
]);
export const filingDecisionResponseSchema = z.object({
  decision: filingDecisionSchema,
});
export const filingDecisionTimelineSchema = z.object({
  entries: z.array(
    z.object({
      decision: filingDecisionSchema,
      filing: publishedFilingSchema,
    })
  ),
  nextCursor: z.string().nullable(),
});
export type FilingDecision = z.infer<typeof filingDecisionSchema>;
export type CreateFilingDecision = z.input<typeof createFilingDecisionSchema>;
export const mandateSchema = z.object({
  id: mandateIdSchema,
  source: filingSourceSchema,
  issuerId: z.string(),
  cik: cik.nullable(),
  question: z.string(),
  questionRevision: questionRevision.default(1),
  watchMetric: watchMetricSchema.nullish(),
  cadence,
  status,
  createdAt: z.iso.datetime(),
  checkedAt: z.iso.datetime().nullable(),
  nextCheckAt: z.iso.datetime().nullable(),
  lastCheckFailed: z.boolean(),
  lastCheckNewCount: z.int().nonnegative().nullish(),
  retryState: z.enum(["scheduled", "queued", "checking"]).nullish(),
  reviewContext: reviewContextSchema.nullable().default(null),
  findings: z.array(mandateFindingSchema),
});
export const mandateListSchema = z.object({
  mandates: z.array(mandateSchema),
  workerConfigured: z.boolean(),
  enabledSources: z.array(filingSourceSchema),
});
export const mandateResponseSchema = z.object({ mandate: mandateSchema });
export type Mandate = z.infer<typeof mandateSchema>;
export type CreateMandate = z.input<typeof createMandateSchema>;
export type MandateAction = z.infer<typeof mandateActionSchema>["action"];
export type FilingEvidence = z.infer<typeof filingEvidenceSchema>;

const secUserAgent =
  /^(?=[ -~]{1,200}$).+\s+[^\s@]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/u;
export function isSecConfigured(userAgent: string | undefined) {
  return (
    typeof userAgent === "string" &&
    secUserAgent.test(userAgent.trim()) &&
    userAgent === userAgent.trim()
  );
}

export function enabledMandateSources(
  userAgent: string | undefined
): FilingSource[] {
  return isSecConfigured(userAgent) ? ["sec", "smic"] : ["smic"];
}
