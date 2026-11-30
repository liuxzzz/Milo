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
export const createMandateSchema = z.strictObject({
  requestId: z.uuid(),
  cik,
  question: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .refine((text) => !text.includes("\u0000")),
  cadence,
});
export const mandateActionSchema = z.strictObject({
  action: z.enum(["pause", "resume", "stop"]),
});
export const filingEvidenceSchema = z.object({
  accession: z.string().regex(/^\d{10}-\d{2}-\d{6}$/u),
  form: z.string().min(1).max(32),
  filedOn: z.iso.date(),
  title: z.string().min(1).max(512),
  url: z.string().max(2048).regex(secArchive),
  summary: z.string().min(1).max(12_000),
});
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
});
export const filingDecisionSchema = z.object({
  id: z.uuid(),
  assessment,
  note: decisionNote,
  createdAt: z.iso.datetime(),
});
export const filingDecisionResponseSchema = z.object({
  decision: filingDecisionSchema,
});
export const filingDecisionTimelineSchema = z.object({
  entries: z.array(
    z.object({ decision: filingDecisionSchema, filing: filingEvidenceSchema })
  ),
  nextCursor: z.string().nullable(),
});
export type FilingDecision = z.infer<typeof filingDecisionSchema>;
export type CreateFilingDecision = z.infer<typeof createFilingDecisionSchema>;
export const mandateSchema = z.object({
  id: z.uuid(),
  cik,
  question: z.string(),
  cadence,
  status,
  createdAt: z.iso.datetime(),
  checkedAt: z.iso.datetime().nullable(),
  nextCheckAt: z.iso.datetime().nullable(),
  lastCheckFailed: z.boolean(),
  findings: z.array(
    filingEvidenceSchema.extend({
      latestDecision: filingDecisionSchema.nullable().default(null),
    })
  ),
});
export const mandateListSchema = z.object({
  mandates: z.array(mandateSchema),
  workerConfigured: z.boolean(),
});
export const mandateResponseSchema = z.object({ mandate: mandateSchema });
export type Mandate = z.infer<typeof mandateSchema>;
export type CreateMandate = z.infer<typeof createMandateSchema>;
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
