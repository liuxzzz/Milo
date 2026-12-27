import type { ConversationTurn, ReviewCalendars } from "@milo/contracts";
import { Decimal } from "@milo/domain";
import { type ReviewAction, reviewTarget } from "./review-action";

export type Calendar = ReviewCalendars[number];
export type CalendarDay = Calendar["days"][number];
export const weekdays = ["一", "二", "三", "四", "五", "六", "日"];
export const calendarStatus = {
  matched: "三方一致",
  mismatch: "三方不一致",
  incomplete: "核对数据不全",
} as const;

export function dailyAmount(amount: string | null) {
  if (amount === null) {
    return { sign: "缺", text: "未提供", label: "未提供" };
  }
  const value = new Decimal(amount);
  if (value.isZero()) {
    return { sign: "0", text: amount, label: `持平 ${amount}` };
  }
  if (value.isNegative()) {
    return { sign: "亏", text: amount, label: `亏损 ${amount}` };
  }
  return { sign: "盈", text: `+${amount}`, label: `盈利 ${amount}` };
}

// Calendar dates are already local to the ledger. UTC arithmetic keeps the
// first weekday and month boundaries identical in every browser time zone.
export function monthCells(calendar: Calendar) {
  const first = new Date(`${calendar.month}-01T00:00:00Z`);
  const offset = (first.getUTCDay() + 6) % 7;
  first.setUTCMonth(first.getUTCMonth() + 1, 0);
  const byDate = new Map(calendar.days.map((day) => [day.date, day]));
  return Array.from({ length: first.getUTCDate() }, (_, index) => {
    const number = index + 1;
    const date = `${calendar.month}-${String(number).padStart(2, "0")}`;
    const column = ((offset + index) % 7) + 1;
    return {
      date,
      column,
      number,
      record: byDate.get(date),
      afterCutoff: date > calendar.through,
      label: `${date} 星期${weekdays[column - 1]}`,
    };
  });
}

export interface CalendarChoice {
  account: number;
  date: string;
  topic: "收益归因" | "交易流水";
}

export type CalendarAction = ReviewAction<CalendarChoice>;

export function calendarTarget(
  latest: ConversationTurn | undefined,
  month: string | null,
  blocked: boolean
) {
  if (!latest?.calendars?.length) {
    return null;
  }
  const { calendars } = latest;
  return reviewTarget<CalendarChoice>(
    latest,
    month,
    blocked,
    "calendar",
    ({ account, date, topic }) => {
      const calendar = calendars.find((item) => item.account === account);
      if (
        !calendar ||
        date > calendar.through ||
        !calendar.days.some((day) => day.date === date)
      ) {
        return null;
      }
      return `账户${account} ${date} 的${topic}`;
    }
  );
}
