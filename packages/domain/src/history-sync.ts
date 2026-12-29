import {
  type HistoryPlan,
  type HistorySelection,
  historyPlanSchema,
  historySelectionSchema,
  historySyncLimit,
  type ThsMonthSummary,
} from "@milo/contracts";

const chinaDay = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
export function syncToday(now: Date) {
  return chinaDay.format(now);
}

// Include both boundary months. A rolling year frequently spans 13 reports.
export function planHistorySync(
  selection: HistorySelection,
  rows: Pick<ThsMonthSummary, "month" | "through" | "revision">[],
  now: Date
): HistoryPlan | null {
  const checked = historySelectionSchema.safeParse(selection);
  const today = syncToday(now);
  if (!checked.success || selection.last > today.slice(0, 7)) {
    return null;
  }
  const { first, last } = checked.data;
  const months = new Map(rows.map((v) => [v.month, v]));
  if (months.size !== rows.length) {
    return null;
  }
  const cursor = new Date(`${first}-01T00:00:00Z`);
  const entries: HistoryPlan["entries"] = [];
  for (let i = 0; i < historySyncLimit; i += 1) {
    const month = cursor.toISOString().slice(0, 7);
    cursor.setUTCMonth(cursor.getUTCMonth() + 1, 1);
    const end = new Date(cursor.getTime() - 86_400_000)
      .toISOString()
      .slice(0, 10);
    const saved = months.get(month);
    const stored = saved
      ? { through: saved.through, revision: saved.revision }
      : null;
    entries.push({
      month,
      through: month === today.slice(0, 7) ? today : end,
      stored,
    });
    if (month === last) {
      return historyPlanSchema.safeParse({ first, last, entries }).data ?? null;
    }
  }
  return null;
}
