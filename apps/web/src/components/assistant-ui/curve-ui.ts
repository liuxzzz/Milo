import type { ConversationTurn, ReviewCurves } from "@milo/contracts";
import { Decimal } from "@milo/domain";
import type { CalendarChoice } from "./calendar-ui";
import { type ReviewAction, reviewTarget } from "./review-action";

export type Curve = ReviewCurves[number];
export const drawdownTopics = [
  "回撤期间的收益归因",
  "回撤期间的交易流水",
  "谷底当天的盈亏日历",
] as const;
type CurveChoice =
  | CalendarChoice
  | { account: number; topic: (typeof drawdownTopics)[number] };
export type CurveAction = ReviewAction<CurveChoice>;

export function curveTarget(
  latest: ConversationTurn | undefined,
  month: string | null,
  blocked: boolean
) {
  if (!latest?.curves?.length) {
    return null;
  }
  const { curves } = latest;
  return reviewTarget<CurveChoice>(
    latest,
    month,
    blocked,
    "curve",
    (choice) => {
      const { account, topic } = choice;
      const curve = curves.find((entry) => entry.account === account);
      if (!curve) {
        return null;
      }
      if ("date" in choice) {
        const { date } = choice;
        if (
          date < curve.start ||
          date > curve.end ||
          !curve.points.some((p) => p.date === date)
        ) {
          return null;
        }
        return `账户${account} ${date} 的${topic}`;
      }
      return curve.drawdown && drawdownTopics.includes(choice.topic)
        ? `账户${account} ${topic}`
        : null;
    }
  );
}

export function returnLabel(value: string) {
  return `${!value.startsWith("+") && new Decimal(value).gt(0) ? "+" : ""}${value}%`;
}

export type Metric = "原始净值指数" | "净值收益率" | "回撤";

export function metricLabel(metric: Metric, value: string) {
  const format = (text: string) => {
    if (metric === "净值收益率") {
      return returnLabel(text);
    }
    return metric === "回撤" ? `${text}%` : text;
  };
  const full = format(value);
  if (full.length <= 10) {
    return { full, compact: full };
  }
  const n = new Decimal(value);
  const rounded = n.toDecimalPlaces(metric === "原始净值指数" ? 4 : 2);
  const short =
    rounded.isZero() || rounded.toString().length > 7
      ? n.toExponential(2)
      : rounded.toString();
  const prefix = n.eq(short) ? "" : "约 ";
  return { full, compact: `${prefix}${format(short)}` };
}

function tick(value: Decimal) {
  const compact = value.toSignificantDigits(3);
  return `${compact.toString().length > 7 ? compact.toExponential(1) : compact}%`;
}

// Only convert ratios and calendar offsets for display. Never round a
// source amount or synthesize a value on a date with no recorded NAV.
export function curvePlot(curve: Curve) {
  const { points, drawdown } = curve;
  const first = Date.parse(points[0]?.date ?? curve.start);
  const last = Date.parse(points.at(-1)?.date ?? curve.end);
  const span = (last - first) / 86_400_000;
  const values = points.map((point) => new Decimal(point.returnPct));
  const high = Decimal.max(0, ...values);
  const low = Decimal.min(0, ...values);
  const spread = high.minus(low);
  const height = (value: Decimal) =>
    spread.isZero() ? 50 : high.minus(value).div(spread).times(100).toNumber();
  const zero = height(new Decimal(0));
  const ticks = [{ y: zero, text: "0%" }];
  if (zero > 14 && high.gt(0)) {
    ticks.push({ y: 0, text: tick(high) });
  }
  if (zero < 86 && low.lt(0)) {
    ticks.push({ y: 100, text: tick(low) });
  }
  const rows = points.map((point, index) => {
    const day = (Date.parse(point.date) - first) / 86_400_000;
    const x = (day / span) * 100;
    const y = height(new Decimal(point.returnPct));
    return { ...point, index, day, x, y, initial: point.date < curve.start };
  });
  const line = rows
    .map(({ x, y }) => `${x.toFixed(5)},${y.toFixed(5)}`)
    .join(" ");
  const at = (date?: string | null) => rows.find((row) => row.date === date);
  return {
    rows,
    first,
    span,
    ticks,
    line,
    peak: at(drawdown?.peak),
    trough: at(drawdown?.trough),
    recovery: at(drawdown?.recovery),
  };
}

export type CurvePlot = ReturnType<typeof curvePlot>;

export function locateDay(plot: CurvePlot, day: number) {
  const { rows } = plot;
  let left = 0;
  let right = rows.length;
  while (left < right) {
    const middle = Math.floor((left + right) / 2);
    if ((rows[middle]?.day ?? Number.POSITIVE_INFINITY) < day) {
      left = middle + 1;
    } else {
      right = middle;
    }
  }
  const previous = rows[left - 1];
  const next = rows[left];
  const exact = next?.day === day ? next : undefined;
  const nearest =
    previous && (!next || day - previous.day <= next.day - day)
      ? previous
      : next;
  return { exact, previous, next: exact ? rows[left + 1] : next, nearest };
}
