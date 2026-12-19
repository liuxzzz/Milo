import { z } from "zod";
import { chatFilingSchema, chatResponseSchema } from "./chat.js";
import { reviewChartsSchema, reviewScopeSchema } from "./trades.js";

export const conversationTurnSchema = z
  .strictObject({
    id: z.uuid(),
    question: z.string().max(4000),
    holdingsOnly: z.literal(true).optional(),
    local: z.literal(true).optional(),
    review: reviewScopeSchema.optional(),
    charts: reviewChartsSchema.optional(),
    answer: chatResponseSchema.shape.text.nullable(),
    filing: chatFilingSchema.optional(),
    announcement: z.literal(true).optional(),
    draftId: z.uuid().optional(),
    confirmingDraftId: z.uuid().optional(),
  })
  .refine(
    (t) =>
      !(
        t.holdingsOnly &&
        (t.local ||
          t.announcement ||
          t.filing ||
          t.confirmingDraftId ||
          t.draftId ||
          t.review ||
          t.charts)
      )
  )
  .refine((t) =>
    t.announcement
      ? t.question === "" && Boolean(t.answer && t.filing)
      : Boolean(t.question.trim())
  );
export type ConversationTurn = z.infer<typeof conversationTurnSchema>;

export const conversationReplySchema = z.object({
  turn: conversationTurnSchema,
  shortened: z.boolean().optional(),
});

export const createConversationSchema = z.strictObject({
  id: z.uuid(),
  imported: z.array(conversationTurnSchema).max(48).optional(),
});
export const conversationMessageSchema = z
  .strictObject({
    id: z.uuid(),
    question: z.string().trim().min(1).max(4000),
    after: z.uuid().nullable(),
    holdingsOnly: z.literal(true).optional(),
    local: z.literal(true).optional(),
  })
  .refine(({ holdingsOnly, local }) => !(holdingsOnly && local));
export const conversationSummarySchema = z.object({
  id: z.uuid(),
  title: z.string(),
  updatedAt: z.iso.datetime(),
});
export type ConversationSummary = z.infer<typeof conversationSummarySchema>;
export const conversationPageSchema = z.object({
  conversation: conversationSummarySchema,
  turns: z.array(conversationTurnSchema),
  before: z.string().nullable(),
  busyUntil: z.iso.datetime().nullable(),
});
export type ConversationPage = z.infer<typeof conversationPageSchema>;

export const conversationDirectorySchema = z.object({
  conversations: z.array(conversationSummarySchema),
  tracking: z.array(
    z.object({
      id: z.uuid(),
      question: z.string(),
      issuerId: z.string(),
      source: z.enum(["smic", "sec"]),
      cadence: z.enum(["daily", "weekly"]),
    })
  ),
});
export type ConversationDirectory = z.infer<typeof conversationDirectorySchema>;
