import { z } from "zod";

export const secCik = z
  .string()
  .trim()
  .regex(/^\d{1,10}$/u)
  .refine((value) => Number(value) > 0)
  .transform((value) => value.padStart(10, "0"));
const secIssuer = { source: z.literal("sec"), issuerId: secCik };
const smicIssuer = { source: z.literal("smic"), issuerId: z.literal("688981") };

export const issuerKeySchema = z.discriminatedUnion("source", [
  z.strictObject(secIssuer),
  z.strictObject(smicIssuer),
]);
export type IssuerKey = z.infer<typeof issuerKeySchema>;

const rationale = z
  .string()
  .trim()
  .min(1)
  .max(2000)
  .refine((value) => !value.includes("\u0000"));
const reviewQuestion = z
  .string()
  .trim()
  .max(1000)
  .refine((value) => !value.includes("\u0000"));
const revisionFields = {
  id: z.uuid(),
  revision: z.int32().positive(),
  rationale,
  reviewQuestion,
  createdAt: z.iso.datetime(),
};

export const issuerThesisSchema = z.discriminatedUnion("source", [
  z.object({ ...secIssuer, ...revisionFields }),
  z.object({ ...smicIssuer, ...revisionFields }),
]);
export type IssuerThesis = z.infer<typeof issuerThesisSchema>;
export const saveIssuerThesisSchema = z.strictObject({
  requestId: z.uuid(),
  expectedRevision: z.int32().nonnegative(),
  rationale,
  reviewQuestion,
});
export type SaveIssuerThesis = z.infer<typeof saveIssuerThesisSchema>;
export const issuerThesisResponseSchema = z.object({
  thesis: issuerThesisSchema.nullable(),
});
export const issuerThesisHistorySchema = z.object({
  entries: z.array(issuerThesisSchema),
  nextCursor: z.int32().positive().nullable(),
});
export type IssuerThesisHistory = z.infer<typeof issuerThesisHistorySchema>;

const directoryCursor = z
  .string()
  .regex(/^(?:sec:(?!0{10}$)\d{10}|smic:688981)$/u);
export const issuerThesisDirectoryCursorSchema = directoryCursor
  .transform((cursor) => {
    const [source, issuerId] = cursor.split(":");
    return { source, issuerId };
  })
  .pipe(issuerKeySchema);
const directoryFields = {
  revision: revisionFields.revision,
  createdAt: revisionFields.createdAt,
};
export const issuerThesisDirectorySchema = z.object({
  entries: z.array(
    z.discriminatedUnion("source", [
      z.strictObject({ ...secIssuer, ...directoryFields }),
      z.strictObject({ ...smicIssuer, ...directoryFields }),
    ])
  ),
  nextCursor: directoryCursor.nullable(),
});
export type IssuerThesisDirectory = z.infer<typeof issuerThesisDirectorySchema>;
