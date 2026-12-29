import { z } from "zod";
import {
  allocationChartSchema,
  allocationMode,
  belongsToAllocation,
} from "./allocation.js";
import {
  belongsToHoldingFilings,
  holdingFilingsSchema,
  localAllocationScope,
} from "./holding-filings.js";
import { filingIdentifierSchema, mandateIdSchema } from "./mandates.js";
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
// Routes, stored turns and Agent requests share the same routing flags.
export const chatScopeFields = {
  holdingsOnly: z.literal(true).optional(),
  local: z.literal(true).optional(),
  historyMonth: thsMonthKey.optional(),
  allocation: z.literal(true).optional(),
};

export function matchesReviewMonth({
  historyMonth,
  local,
  review,
}: {
  historyMonth?: string | undefined;
  local?: true | undefined;
  review?: z.infer<typeof reviewScopeSchema> | undefined;
}) {
  return historyMonth
    ? local &&
        (!review ||
          ((review.kind === "ths" ||
            review.kind === "habits" ||
            review.kind === "investigation") &&
            review.month === historyMonth))
    : review?.kind !== "ths" &&
        review?.kind !== "habits" &&
        review?.kind !== "investigation";
}

export const chatRequestSchema = z
  .strictObject({
    filing: chatFilingSchema.optional(),
    ...chatScopeFields,
    review: reviewScopeSchema.optional(),
    turnsSinceFiling: z.int().min(0).max(23).optional(),
    draftId: z.uuid().optional(),
    messages: z
      .array(chatMessage)
      .min(1)
      .max(24)
      .refine((messages) => messages.at(-1)?.role === "user"),
  })
  .refine(allocationMode)
  .refine(localAllocationScope)
  .refine(matchesReviewMonth)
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
// Apply all evidence and chart checks to provider replies and stored turns.
// safeExtend keeps these refinements when either envelope adds fields.
export const reviewResultSchema = z
  .strictObject({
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
    review: reviewScopeSchema.optional(),
    draftId: z.uuid().optional(),
  })
  .refine(belongsToHabits)
  .refine(belongsToHoldingFilings)
  .refine(belongsToPositionChart)
  .refine(belongsToTimeline)
  .refine(belongsToClosures)
  .refine(belongsToAllocation)
  .refine(belongsToCurve)
  .refine(belongsToDrawdown)
  .refine(belongsToCalendar);
export const chatResponseSchema = reviewResultSchema.safeExtend({
  text: z.string().trim().min(1).max(16_000),
});
export type ChatRequest = z.infer<typeof chatRequestSchema>;
export type ChatResponse = z.infer<typeof chatResponseSchema>;
