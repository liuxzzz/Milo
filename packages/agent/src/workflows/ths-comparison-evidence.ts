import type { ReviewScope, StoredThsMonth } from "@milo/contracts";
import type { Period } from "./review-period.js";
import {
  type PeriodEvidence,
  type PeriodTurn,
  periodDirectory,
  readPeriodWindows,
} from "./ths-period-evidence.js";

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

export interface ComparisonEvidence extends PeriodEvidence {
  data: StoredThsMonth;
  earlier: ReturnType<typeof side>;
  later: ReturnType<typeof side>;
}

export async function periodSeries(
  turn: PeriodTurn,
  ranges: Period[],
  expected?: Comparison["earlier"][]
) {
  const result = await readPeriodWindows(turn, ranges, expected);
  if (typeof result === "string") {
    return result;
  }
  const {
    directory: { lookup: combined },
    windows,
  } = result;
  return {
    directory: result.directory,
    months: result.months,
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
  return {
    directory: series.directory,
    months: series.months,
    data: series.data,
    earlier,
    later,
  };
}
