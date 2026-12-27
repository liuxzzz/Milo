import type { ReviewScope, StoredThsMonth } from "@milo/contracts";
import type { Period } from "./review-period.js";
import { rangeMonths } from "./ths-cycle-evidence.js";
import {
  type PeriodTurn,
  periodDirectory,
  readPeriodHistory,
} from "./ths-period-review.js";

type Scope = Extract<ReviewScope, { kind: "ths" }>;
export type Comparison = NonNullable<Scope["comparison"]>;
export type ComparisonScope = Scope & { comparison: Comparison };
interface Ranges {
  earlier: Period;
  later: Period;
}

function pin(range: Period, months: StoredThsMonth[]) {
  return {
    start: range.start,
    end: range.end,
    versions: months.map((m) => m.revision),
  };
}

function side(data: StoredThsMonth, months: StoredThsMonth[], range: Period) {
  return {
    months,
    period: pin(range, months),
    directory: periodDirectory(data, months, range),
    through: months.at(-1)?.through ?? range.end,
  };
}

export interface ComparisonEvidence {
  data: StoredThsMonth;
  earlier: ReturnType<typeof side>;
  later: ReturnType<typeof side>;
}

function same(a: Period, b: Period) {
  return a.start === b.start && a.end === b.end;
}

// Read a single consistent snapshot. Only the requested windows supply
// evidence and security labels, even when intervening months are present.
export async function periodSeries(
  turn: PeriodTurn,
  ranges: Period[],
  expected?: Comparison["earlier"][]
) {
  const { data, readRange, signal } = turn;
  const [start, ...rest] = ranges;
  const end = ranges.at(-1);
  if (!(start && end)) {
    return "请指定比较日期。";
  }
  const first = start.start.slice(0, 7);
  const last = end.end.slice(0, 7);
  const total = ranges.reduce(
    (count, p) =>
      count + rangeMonths(p.start.slice(0, 7), p.end.slice(0, 7)).length,
    0
  );
  if (total > 1200) {
    return "比较区间合计过长，请缩短日期范围。";
  }
  const all =
    first === last && first === data.month
      ? [data]
      : ((await readRange?.(first, last)) ?? []);
  signal.throwIfAborted();
  if (all.some((m) => m.month === data.month && m.revision !== data.revision)) {
    return "相关月报已更新，请重新比较。";
  }
  const cached = {
    ...turn,
    readRange: (a: string, b: string) =>
      Promise.resolve(all.filter((m) => m.month >= a && m.month <= b)),
  };
  const prior = turn.prior?.period;
  const results = await Promise.all(
    ranges.map((period, i) =>
      readPeriodHistory(
        cached,
        period,
        expected?.[i] ?? (prior && same(prior, period) ? prior : undefined)
      )
    )
  );
  const problems = results.flatMap((result, i) => {
    if (typeof result !== "string") {
      return [];
    }
    const label = ranges.length === 2 ? ["前期", "后期"][i] : `第${i + 1}期`;
    return [`${label} · ${result}`];
  });
  if (problems.length) {
    return problems.join("\n\n");
  }
  const windows = results.filter((result) => typeof result !== "string");
  const months = [...new Map(windows.flat().map((m) => [m.month, m])).values()];
  const combined = periodDirectory(data, months, start, ...rest).lookup;
  return {
    data: combined,
    windows: ranges.map((range, i) => side(combined, windows[i] ?? [], range)),
  };
}

export async function comparisonEvidence(
  turn: PeriodTurn,
  ranges: Ranges,
  expected?: Comparison
): Promise<ComparisonEvidence | string> {
  const series = await periodSeries(
    turn,
    [ranges.earlier, ranges.later],
    expected && [expected.earlier, expected.later]
  );
  if (typeof series === "string") {
    return series;
  }
  const [earlier, later] = series.windows;
  if (!(earlier && later)) {
    return "请指定两个区间。";
  }
  return { data: series.data, earlier, later };
}
