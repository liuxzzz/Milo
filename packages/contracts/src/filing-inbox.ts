import { z } from "zod";
import { issuerKeySchema } from "./issuer-thesis.js";
import {
  filingEvidenceSchema,
  filingIdentifierSchema,
  filingSourceSchema,
  mandateFindingSchema,
  mandateIdSchema,
} from "./mandates.js";

export const filingInboxScopeSchema = z.enum(["unread", "all", "unannounced"]);
export type FilingInboxScope = z.infer<typeof filingInboxScopeSchema>;
const filingKeyFields = {
  mandateId: mandateIdSchema,
  accession: filingIdentifierSchema,
};
export const filingAnnouncementReceiptSchema = z.strictObject({
  ...filingKeyFields,
  announced: z.literal(true),
});
export const setFilingReadSchema = z.strictObject({
  ...filingKeyFields,
  isRead: z.boolean(),
});
export type SetFilingRead = z.infer<typeof setFilingReadSchema>;

const collectedAt = z.iso
  .datetime({ precision: 3 })
  .refine((value) => !value.startsWith("0000"))
  .nullable();
export const filingInboxCursorSchema = z.strictObject({
  ...filingKeyFields,
  collectedAt,
  filedOn: filingEvidenceSchema.shape.filedOn,
});
export type FilingInboxCursor = z.infer<typeof filingInboxCursorSchema>;
export const filingInboxCursorTokenSchema = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[A-Za-z0-9_-]+$/u);

const filingInboxEntrySchema = z
  .object({
    mandateId: mandateIdSchema,
    source: filingSourceSchema,
    issuerId: z.string(),
    collectedAt,
    isRead: z.boolean().nullable(),
    filing: mandateFindingSchema,
  })
  .refine(({ source, issuerId, filing }) => {
    const key = issuerKeySchema.safeParse({ source, issuerId });
    return (
      key.success &&
      key.data.issuerId === issuerId &&
      source === ("source" in filing ? filing.source : "sec")
    );
  });
export type FilingInboxEntry = z.infer<typeof filingInboxEntrySchema>;
export const filingInboxPageSchema = z.object({
  entries: z.array(filingInboxEntrySchema),
  nextCursor: filingInboxCursorTokenSchema.nullable(),
});
export type FilingInboxPage = z.infer<typeof filingInboxPageSchema>;
