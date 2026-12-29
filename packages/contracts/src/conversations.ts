import { z } from "zod";
import { allocationMode } from "./allocation.js";
import {
  chatFilingSchema,
  chatResponseSchema,
  chatScopeFields,
  matchesReviewMonth,
  reviewResultSchema,
} from "./chat.js";
import { localAllocationScope } from "./holding-filings.js";

export const conversationTurnSchema = reviewResultSchema
  .safeExtend({
    id: z.uuid(),
    question: z.string().max(4000),
    ...chatScopeFields,
    answer: chatResponseSchema.shape.text.nullable(),
    filing: chatFilingSchema.optional(),
    announcement: z.literal(true).optional(),
    confirmingDraftId: z.uuid().optional(),
  })
  .refine(
    (t) =>
      !t.allocation ||
      (!(
        t.filing ||
        t.announcement ||
        t.confirmingDraftId ||
        t.draftId ||
        t.calendars ||
        t.curves ||
        t.charts
      ) &&
        (!(t.allocationChart || t.review) || Boolean(t.answer)))
  )
  .refine(
    (t) =>
      !(
        t.timeline ||
        t.closures ||
        t.drawdownDays ||
        (t.review?.kind === "ths" &&
          (t.review.drawdownPage || t.review.curveOrigin?.drawdownPage)) ||
        t.positionChart ||
        t.habits ||
        t.review?.kind === "investigation" ||
        (t.review?.kind === "ths" && t.review.closures)
      ) ||
      Boolean(
        t.local &&
          t.historyMonth &&
          t.answer &&
          !t.filing &&
          !t.announcement &&
          !t.confirmingDraftId
      )
  )
  .refine((t) => !(t.calendars || t.curves) || Boolean(t.local && t.answer))
  .refine(allocationMode)
  .refine(localAllocationScope)
  .refine(matchesReviewMonth)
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
          t.charts ||
          t.calendars ||
          t.curves)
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
    ...chatScopeFields,
  })
  .refine(allocationMode)
  .refine(
    ({ holdingsOnly, local, historyMonth }) =>
      !(holdingsOnly && local) && (!historyMonth || local)
  );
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
