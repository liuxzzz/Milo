import { z } from "zod";
import { thsMonthKey } from "./ths-history.js";

export const calendarScopeSchema = z
  .strictObject({
    month: thsMonthKey,
    revision: z.uuid(),
    accounts: z
      .array(z.int().positive())
      .min(1)
      .max(2)
      .refine((items) =>
        items.every((n, index) => n > (items[index - 1] ?? 0))
      ),
    focus: z.enum(["best", "worst"]).optional(),
    selectedDate: z.iso.date().optional(),
  })
  .refine(
    ({ month, selectedDate, focus, accounts }) =>
      !selectedDate ||
      (!focus && accounts.length === 1 && selectedDate.startsWith(month))
  );

const amount = z
  .string()
  .max(120)
  .regex(/^-?\d+(?:\.\d+)?(?:e[+-]?\d{1,2})?$/iu)
  .nullable();
const day = z
  .strictObject({
    date: z.iso.date(),
    profit: amount,
    calendarProfit: amount,
    entries: z.int().min(0).max(10_000),
    status: z.enum(["matched", "mismatch", "incomplete"]),
  })
  .refine(
    (row) =>
      row.status !== "matched" ||
      (row.profit !== null && row.calendarProfit !== null)
  );

// Calendar snapshots belong to an answer only. Never carry their daily
// amounts or entry counts in a subsequent request.
const calendar = z
  .strictObject({
    month: thsMonthKey,
    through: z.iso.date(),
    account: z.int().positive(),
    kind: z.enum(["stock", "fund"]),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/u)
      .nullable(),
    selectedDate: z.iso.date().optional(),
    days: z.array(day).max(31),
  })
  .refine(
    ({ month, through, days, selectedDate }) =>
      through.startsWith(month) &&
      (!selectedDate || days.some((row) => row.date === selectedDate)) &&
      days.every(
        ({ date }, i) =>
          date.startsWith(month) &&
          date <= through &&
          date > (days[i - 1]?.date ?? "")
      )
  );
export const reviewCalendarsSchema = z
  .array(calendar)
  .min(1)
  .max(2)
  .refine((items) =>
    items.every(
      (item, index) =>
        item.through === items[0]?.through &&
        item.account > (items[index - 1]?.account ?? 0)
    )
  );
export type ReviewCalendars = z.infer<typeof reviewCalendarsSchema>;

export function belongsToCalendar({
  calendars,
  review,
}: {
  calendars?: ReviewCalendars | undefined;
  review?:
    | {
        kind: string;
        view?: string | undefined;
        calendar?: z.infer<typeof calendarScopeSchema> | undefined;
      }
    | undefined;
}) {
  if (!calendars) {
    return true;
  }
  const scope = review?.calendar;
  return Boolean(
    review?.kind === "ths" &&
      review.view === "calendar" &&
      scope &&
      calendars.length === scope.accounts.length &&
      calendars.every(
        (item, i) =>
          item.month === scope.month &&
          item.account === scope.accounts[i] &&
          item.selectedDate === scope.selectedDate
      )
  );
}
