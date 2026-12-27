import { z } from "zod";
import type { ReviewScope } from "./trades.js";

export const drawdownPageSize = 6;
const iso = z.iso.date();
const offset = z.int().nonnegative().multipleOf(drawdownPageSize);
const value = z
  .string()
  .max(120)
  .regex(/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/iu)
  .refine((v) => Number.isFinite(Number(v)));
const leader = z.strictObject({
  label: z.string().trim().min(1).max(256),
  profit: value,
  ties: z.int().positive().max(10_000),
});
const day = z
  .strictObject({
    date: iso,
    profit: value.nullable(),
    drawdownPct: value
      .refine((raw) => Number(raw) >= 0 && Number(raw) <= 100)
      .nullable(),
    entries: z.int().nonnegative().max(10_000),
    status: z.enum(["matched", "incomplete", "mismatch"]),
    drag: leader.optional(),
    gain: leader.optional(),
  })
  .refine(({ status, profit, drag, gain }) =>
    status === "matched"
      ? profit !== null &&
        (!drag || Number(drag.profit) < 0) &&
        (!gain || Number(gain.profit) > 0)
      : !(drag || gain)
  );

export const drawdownPageSchema = z.strictObject({
  offset,
  dates: z
    .array(iso)
    .min(1)
    .max(drawdownPageSize)
    .refine((d) => d.every((v, i) => v > (d[i - 1] ?? ""))),
});

export const reviewDrawdownDaysSchema = z
  .strictObject({
    account: z.int().positive(),
    peak: iso,
    trough: iso,
    start: iso,
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/u)
      .nullable(),
    offset,
    count: z.int().positive().max(37_200),
    items: z.array(day).min(1).max(drawdownPageSize),
  })
  .refine(({ peak, trough, start, offset: skip, count, items }) => {
    const last = items.at(-1);
    return (
      peak < start &&
      start <= trough &&
      count <= 1 + (Date.parse(trough) - Date.parse(start)) / 86_400_000 &&
      items.length === Math.min(drawdownPageSize, count - skip) &&
      items.every(
        (r, i) =>
          r.date >= start &&
          r.date <= trough &&
          r.date > (items[i - 1]?.date ?? "")
      ) &&
      (skip + items.length === count
        ? last?.date === trough && Number(last.drawdownPct) > 0
        : last?.date !== trough)
    );
  });
export type ReviewDrawdownDays = z.infer<typeof reviewDrawdownDaysSchema>;

interface Period {
  end: string;
  start: string;
  versions: string[];
}
type Source = Period & { accounts: number[] };
interface Scope {
  account?: number | undefined;
  asset?: string | undefined;
  choices?: unknown;
  clearChoices?: unknown;
  comparison?: unknown;
  curve?: Source | undefined;
  curveOrigin?:
    | { source: Source; account: number; drawdownPage?: Page | undefined }
    | undefined;
  cycle?: unknown;
  drawdownPage?: Page | undefined;
  entry?: unknown;
  month: string;
  offset?: number | undefined;
  period?: Period | undefined;
  position?: unknown;
  revision: string;
  view: string;
  windowRows?: { date?: string | undefined } | undefined;
}
type Page = z.infer<typeof drawdownPageSchema>;
function monthIndex(date: string) {
  return Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));
}
function sourcePage(
  page: Page,
  source: Source,
  account: number,
  month: string,
  revision: string
) {
  const selected =
    source.versions[monthIndex(month) - monthIndex(source.start)];
  return (
    source.accounts.length === 1 &&
    source.accounts[0] === account &&
    (selected === undefined || selected === revision) &&
    page.dates.every((d) => d >= source.start && d <= source.end)
  );
}

// L/D lists, fees and replays stay under the period or position view.
// Monthly trade references and a second period cannot own a single day.
function validDayView(s: Scope, date: string) {
  if (s.choices || s.clearChoices || s.entry || s.cycle || s.comparison) {
    return false;
  }
  if (s.windowRows?.date && s.windowRows.date !== date) {
    return false;
  }
  return s.position
    ? s.view === "positions"
    : s.view === "contribution" || s.view === "cash";
}

export function validDrawdownScope(s: Scope) {
  const {
    month,
    revision,
    curve,
    curveOrigin: origin,
    drawdownPage: page,
    period,
  } = s;
  if (page) {
    return Boolean(
      curve &&
        s.account &&
        !s.asset &&
        s.offset === undefined &&
        sourcePage(page, curve, s.account, month, revision)
    );
  }
  if (!origin?.drawdownPage) {
    return true;
  }
  const { drawdownPage, source, account } = origin;
  return Boolean(
    period &&
      period.start === period.end &&
      validDayView(s, period.start) &&
      drawdownPage.dates.includes(period.start) &&
      source.versions[monthIndex(period.start) - monthIndex(source.start)] ===
        period.versions[0] &&
      sourcePage(drawdownPage, source, account, month, revision)
  );
}

export function belongsToDrawdown(input: {
  drawdownDays?: ReviewDrawdownDays | undefined;
  review?: ReviewScope | undefined;
  charts?: { title: string }[] | undefined;
  curves?: unknown;
  calendars?: unknown;
  timeline?: unknown;
  closures?: unknown;
  habits?: unknown;
  allocationChart?: unknown;
  holdingFilings?: unknown;
  positionChart?: unknown;
  draftId?: unknown;
}) {
  const { drawdownDays: card, review } = input;
  const scope = review?.kind === "ths" ? review : undefined;
  const page = scope?.drawdownPage;
  if (!(page || scope?.curveOrigin?.drawdownPage)) {
    return !card;
  }
  if (
    input.curves ||
    input.calendars ||
    input.closures ||
    input.habits ||
    input.allocationChart ||
    input.holdingFilings ||
    input.draftId
  ) {
    return false;
  }
  if (!page) {
    // Timeline and position cards have their own scope checks. Only a
    // single-account contribution chart belongs to the day itself.
    return (
      !card &&
      (!input.charts ||
        (scope?.view === "contribution" &&
          !scope.windowRows &&
          input.charts.length === 1 &&
          input.charts[0]?.title === "期间盈亏贡献"))
    );
  }
  if (input.charts || input.timeline || input.positionChart) {
    return false;
  }
  if (!card) {
    return true;
  }
  const range = scope?.curve;
  return Boolean(
    range &&
      card.account === scope?.account &&
      card.trough <= range.end &&
      Math.max(Date.parse(range.start), Date.parse(card.peak) + 86_400_000) ===
        Date.parse(card.start) &&
      page.offset === card.offset &&
      card.items.length === page.dates.length &&
      card.items.every((r, i) => r.date === page.dates[i])
  );
}
