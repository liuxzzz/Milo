import { z } from "zod";
import {
  allocationChartSchema,
  allocationMode,
  belongsToAllocation,
} from "./allocation.js";
import { chatFilingSchema, chatResponseSchema } from "./chat.js";
import {
  belongsToHoldingFilings,
  holdingFilingsSchema,
  localAllocationScope,
} from "./holding-filings.js";
import {
  belongsToCalendar,
  reviewCalendarsSchema,
} from "./review-calendars.js";
import { belongsToClosures, reviewClosuresSchema } from "./review-closures.js";
import { belongsToCurve, reviewCurvesSchema } from "./review-curves.js";
import {
  belongsToDrawdown,
  reviewDrawdownDaysSchema,
} from "./review-drawdown-days.js";
import { belongsToHabits, reviewHabitsSchema } from "./review-habits.js";
import {
  belongsToPositionChart,
  reviewPositionChartSchema,
} from "./review-position-chart.js";
import { belongsToTimeline, reviewTimelineSchema } from "./review-timeline.js";
import { thsMonthKey } from "./ths-history.js";
import { reviewChartsSchema, reviewScopeSchema } from "./trades.js";

export const conversationTurnSchema = z
  .strictObject({
    id: z.uuid(),
    question: z.string().max(4000),
    holdingsOnly: z.literal(true).optional(),
    local: z.literal(true).optional(),
    historyMonth: thsMonthKey.optional(),
    allocation: z.literal(true).optional(),
    review: reviewScopeSchema.optional(),
    charts: reviewChartsSchema.optional(),
    calendars: reviewCalendarsSchema.optional(),
    curves: reviewCurvesSchema.optional(),
    drawdownDays: reviewDrawdownDaysSchema.optional(),
    timeline: reviewTimelineSchema.optional(),
    closures: reviewClosuresSchema.optional(),
    habits: reviewHabitsSchema.optional(),
    positionChart: reviewPositionChartSchema.optional(),
    allocationChart: allocationChartSchema.optional(),
    holdingFilings: holdingFilingsSchema.optional(),
    answer: chatResponseSchema.shape.text.nullable(),
    filing: chatFilingSchema.optional(),
    announcement: z.literal(true).optional(),
    draftId: z.uuid().optional(),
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
  .refine(belongsToHabits)
  .refine(belongsToHoldingFilings)
  .refine(belongsToPositionChart)
  .refine(belongsToTimeline)
  .refine(belongsToClosures)
  .refine(belongsToAllocation)
  .refine(belongsToCurve)
  .refine(belongsToDrawdown)
  .refine(belongsToCalendar)
  .refine((t) => !(t.calendars || t.curves) || Boolean(t.local && t.answer))
  .refine(allocationMode)
  .refine(localAllocationScope)
  .refine(({ historyMonth, local, review }) =>
    historyMonth
      ? local &&
        (!review ||
          ((review.kind === "ths" ||
            review.kind === "habits" ||
            review.kind === "investigation") &&
            review.month === historyMonth))
      : review?.kind !== "ths" &&
        review?.kind !== "habits" &&
        review?.kind !== "investigation"
  )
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
    holdingsOnly: z.literal(true).optional(),
    local: z.literal(true).optional(),
    historyMonth: thsMonthKey.optional(),
    allocation: z.literal(true).optional(),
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
