import { z } from "zod";

const decimal = z
  .string()
  .max(120)
  .regex(/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/iu)
  .refine((v) => Number.isFinite(Number(v)));
const magnitude = decimal.refine((v) => Number(v) >= 0 && Number(v) <= 100);
const point = z.strictObject({
  date: z.iso.date(),
  netValue: decimal.refine((value) => Number(value) > 0),
  returnPct: decimal.refine((value) => Number(value) >= -100),
  drawdownPct: magnitude,
});
const drawdown = z.strictObject({
  peak: z.iso.date(),
  trough: z.iso.date(),
  recovery: z.iso.date().nullable(),
});

const curve = z
  .strictObject({
    start: z.iso.date(),
    end: z.iso.date(),
    account: z.int().positive(),
    kind: z.enum(["stock", "fund"]),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/u)
      .nullable(),
    points: z.array(point).min(2).max(37_201),
    maxDrawdownPct: magnitude,
    drawdown: drawdown.nullable(),
  })
  .refine(({ points, start, end, drawdown: span, maxDrawdownPct: max }) => {
    const [first] = points;
    if (
      !first ||
      start > end ||
      Number(first.returnPct) !== 0 ||
      Number(first.drawdownPct) !== 0
    ) {
      return false;
    }
    // Only the baseline may precede the requested start.
    if (
      !points.every(
        (p, i) =>
          p.date <= end &&
          (!i || (p.date >= start && p.date > (points[i - 1]?.date ?? ""))) &&
          Number(p.drawdownPct) <= Number(max)
      )
    ) {
      return false;
    }
    if (!span) {
      return Number(max) === 0;
    }
    const { peak, trough, recovery } = span;
    return (
      Number(max) > 0 &&
      peak < trough &&
      points.some((p) => p.date === peak && Number(p.drawdownPct) === 0) &&
      points.some((p) => p.date === trough && p.drawdownPct === max) &&
      (recovery === null ||
        (recovery > trough &&
          points.some(
            (p) => p.date === recovery && Number(p.drawdownPct) === 0
          )))
    );
  });

export const reviewCurvesSchema = z
  .array(curve)
  .min(1)
  .max(2)
  .refine((items) =>
    items.every(
      (row, i) =>
        row.start === items[0]?.start &&
        row.end === items[0]?.end &&
        row.account > (items[i - 1]?.account ?? 0)
    )
  );
export type ReviewCurves = z.infer<typeof reviewCurvesSchema>;

export function belongsToCurve({
  curves,
  review,
  charts,
  calendars,
}: {
  curves?: ReviewCurves | undefined;
  charts?: unknown;
  calendars?: unknown;
  review?:
    | {
        kind: string;
        view?: string | undefined;
        curve?: { start: string; end: string; accounts: number[] } | undefined;
      }
    | undefined;
}) {
  if (!curves) {
    return true;
  }
  const scope = review?.curve;
  return Boolean(
    !(charts || calendars) &&
      review?.kind === "ths" &&
      review.view === "curve" &&
      scope &&
      curves.every(
        (c) =>
          c.start === scope.start &&
          c.end === scope.end &&
          scope.accounts.includes(c.account)
      )
  );
}
