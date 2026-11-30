import { z } from "zod";

const cadence = z.enum(["daily", "weekly"]);
const status = z.enum(["active", "paused", "stopped"]);
const cik = z
  .string()
  .trim()
  .regex(/^\d{1,10}$/u)
  .refine((value) => Number(value) > 0)
  .transform((value) => value.padStart(10, "0"));
const secArchive =
  /^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/\d+\/[\w./%-]+$/u;
export const filingSourceSchema = z.enum(["sec", "smic"]);
export type FilingSource = z.infer<typeof filingSourceSchema>;
export const mandateIdSchema = z.uuid();
const commonMandateFields = {
  requestId: mandateIdSchema,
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
export const filingEvidenceSchema = z.strictObject({
  accession: z.string().regex(/^\d{10}-\d{2}-\d{6}$/u),
  form: z.string().min(1).max(32),
  filedOn: z.iso.date(),
  title: z.string().min(1).max(512),
  url: z.string().max(2048).regex(secArchive),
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
  priorDecision: reviewContextSchema.nullable().default(null),
  followUpSummary: followUpSummary.nullable().default(null),
};
const publishedFilingSchema = z.union([
  filingEvidenceSchema.extend(findingContext),
  smicFilingEvidenceSchema.extend(findingContext),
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
  cadence,
  status,
  createdAt: z.iso.datetime(),
  checkedAt: z.iso.datetime().nullable(),
  nextCheckAt: z.iso.datetime().nullable(),
  lastCheckFailed: z.boolean(),
  reviewContext: reviewContextSchema.nullable().default(null),
  findings: z.array(
    z.union([
      filingEvidenceSchema.extend({
        ...findingContext,
        latestDecision: filingDecisionSchema.nullable().default(null),
      }),
      smicFilingEvidenceSchema.extend({
        ...findingContext,
        latestDecision: filingDecisionSchema.nullable().default(null),
      }),
    ])
  ),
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
