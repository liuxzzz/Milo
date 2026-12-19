import { z } from "zod";
import { filingIdentifierSchema, mandateIdSchema } from "./mandates.js";
import { reviewChartsSchema, reviewScopeSchema } from "./trades.js";

export const chatFilingSchema = z.strictObject({
  mandateId: mandateIdSchema,
  accession: filingIdentifierSchema,
});
export type ChatFiling = z.infer<typeof chatFilingSchema>;

export const chatBodyLimit = 64 * 1024;
export const chatRequestIdHeader = "x-milo-chat-request-id";
export const chatRequestIdSchema = z.uuid();
const content = z.string().trim().min(1).max(4000);
const chatMessage = z.discriminatedUnion("role", [
  z.strictObject({ role: z.literal("user"), content }),
  z.strictObject({ role: z.literal("assistant"), content }),
]);
export const chatRequestSchema = z
  .strictObject({
    filing: chatFilingSchema.optional(),
    holdingsOnly: z.literal(true).optional(),
    local: z.literal(true).optional(),
    review: reviewScopeSchema.optional(),
    turnsSinceFiling: z.int().min(0).max(23).optional(),
    draftId: z.uuid().optional(),
    messages: z
      .array(chatMessage)
      .min(1)
      .max(24)
      .refine((messages) => messages.at(-1)?.role === "user"),
  })
  .refine(({ local, holdingsOnly, review, filing, draftId }) => {
    if (holdingsOnly) {
      return !(local || review || filing || draftId);
    }
    return local ? !(filing || draftId) : !review;
  })
  .refine(
    ({ filing, turnsSinceFiling, messages }) =>
      turnsSinceFiling === undefined ||
      (Boolean(filing) &&
        turnsSinceFiling < messages.filter((m) => m.role === "user").length)
  );
export const chatResponseSchema = z.strictObject({
  charts: reviewChartsSchema.optional(),
  review: reviewScopeSchema.optional(),
  draftId: z.uuid().optional(),
  text: z.string().trim().min(1).max(16_000),
});
export type ChatRequest = z.infer<typeof chatRequestSchema>;
export type ChatResponse = z.infer<typeof chatResponseSchema>;
