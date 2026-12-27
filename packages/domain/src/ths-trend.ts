import type { Decimal } from "decimal.js";
import { z } from "zod";
import {
  alignSecurities,
  attributeWindow,
  comparableWindows,
  rankByDelta,
  type Series,
  type Window,
} from "./ths-comparison.js";

interface TrendLine extends Series {
  declining: boolean;
  delta: Decimal | null;
  dragging: boolean;
  improving: boolean;
  positive: boolean;
}
interface Trend {
  currency: string | null;
  lines: TrendLine[];
  note: string;
  periods: ReturnType<typeof attributeWindow>[];
}

const date = z.iso.date();

function checkDates(windows: Window[]): string | undefined {
  if (windows.length < 3 || windows.length > 12) {
    return "请选择 3 到 12 个区间比较盈亏趋势。";
  }
  let previous = "";
  for (const { start, end } of windows) {
    if (
      !(date.safeParse(start).success && date.safeParse(end).success) ||
      start > end
    ) {
      return "请选择有效的起止日期。";
    }
    if (start <= previous) {
      return "请按时间先后选择互不重叠的区间。";
    }
    previous = end;
  }
  return undefined;
}

// The sign of a series and its direction are independent. A security can
// lose money every period while contributing a smaller loss each time.
function classify(series: Series): TrendLine {
  const { values } = series;
  const [first] = values;
  const last = values.at(-1);
  if (!(first && last && values.every((value) => value !== null))) {
    return {
      ...series,
      delta: null,
      dragging: false,
      positive: false,
      improving: false,
      declining: false,
    };
  }
  let previous = first;
  let improving = true;
  let declining = true;
  for (const value of values.slice(1)) {
    improving &&= value.gt(previous);
    declining &&= value.lt(previous);
    previous = value;
  }
  return {
    ...series,
    delta: last.minus(first),
    dragging: values.every((value) => value.lt(0)),
    positive: values.every((value) => value.gt(0)),
    improving,
    declining,
  };
}

/** Compare one account across chronological, disjoint, inclusive ranges. */
export function compareThsTrend(windows: Window[]): Trend {
  const issue = checkDates(windows);
  if (issue) {
    return { periods: [], currency: null, lines: [], note: issue };
  }
  const entries = windows.map((window) => ({
    window,
    period: attributeWindow(window),
  }));
  const periods = entries.map(({ period }) => period);
  const identity = comparableWindows(windows);
  if (typeof identity === "string") {
    return { periods, currency: null, lines: [], note: identity };
  }
  const { currency } = identity;
  const notes: string[] = [];
  if (!currency) {
    notes.push("各期币种均未知，仅比较同一账户的账本原值。");
  }
  if (periods.some(({ report }) => !report?.total)) {
    notes.push("部分区间缺少有效的账户盈亏，无法核实完整的账户趋势。");
  }
  if (periods.some(({ report }) => !report?.reconciled)) {
    notes.push(
      "各期未全部核对一致，差额不分摊到品种。仅比较已知金额，不能据此解释账户整体盈亏变化。"
    );
  }
  const lines = alignSecurities(entries).map(classify);
  if (lines.some((line) => !line.delta)) {
    notes.push("部分品种缺少至少一期有效金额，不补零，不判断趋势。");
  }
  return {
    periods,
    currency,
    lines: lines.sort(rankByDelta),
    note: notes.join(""),
  };
}
