import type { ThsHistoryAccount } from "@milo/contracts";
import { z } from "zod";
import { Money, money } from "./ths-attribution.js";
import { comparableWindows } from "./ths-comparison.js";

interface Point {
  date: string;
  drawdownPct: string;
  netValue: string;
  returnPct: string;
}
interface Curve {
  abovePersonalLimit?: boolean;
  drawdown: { peak: string; recovery: string | null; trough: string } | null;
  maxDrawdownPct: string | null;
  note: string;
  points: Point[];
}

type RecordDay = Pick<ThsHistoryAccount["daily"][number], "date" | "netValue">;
interface Ratio {
  denominator: bigint;
  numerator: bigint;
}
interface Quote {
  date: string;
  netValue: string;
  value: Ratio;
}
interface Window {
  book: ThsHistoryAccount;
  rows: RecordDay[];
}

const date = z.iso.date();
const decimal = /^\+?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/iu;
const one = { numerator: 1n, denominator: 1n };
const zero = { numerator: 0n, denominator: 1n };
const invalid = "缺少有效的正净值指数，无法计算收益曲线和最大回撤。";
const missing = "区间缺少完整的月度净值记录，请先同步相关月份。";
const broken = "缺少与前月最后一条净值同日的期初参考点，请重新同步相关月份。";
const extreme = "净值变化或跨月调整比例超出可计算范围。";

function empty(note: string): Curve {
  return { points: [], note, drawdown: null, maxDrawdownPct: null };
}

function serial(day: string) {
  return Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7));
}

// Keep the scale as a fraction. A shared-day ratio such as 1/3 can recur,
// and a rounded quotient would change ties and exact recovery dates.
function quote(row: RecordDay, scale: Ratio): Quote | undefined {
  const raw = row.netValue;
  if (!raw || raw.length > 80 || !decimal.test(raw)) {
    return undefined;
  }
  const nav = money(raw);
  if (!nav?.gt(0)) {
    return undefined;
  }
  const places = nav.decimalPlaces();
  const digits = BigInt(nav.toFixed(places).replace(".", ""));
  const unit = 10n ** BigInt(places);
  return {
    date: row.date,
    netValue: nav.toString(),
    value: {
      numerator: digits * scale.numerator,
      denominator: unit * scale.denominator,
    },
  };
}

function divide(a: Ratio, b: Ratio): Ratio {
  return {
    numerator: a.numerator * b.denominator,
    denominator: a.denominator * b.numerator,
  };
}

// Reduce once per month and bound the cost of long runs of rebasings.
const scaleLimit = 10n ** 4096n;
function bridge(previous: Quote | undefined, opening?: RecordDay) {
  if (!previous || opening?.date !== previous.date) {
    return broken;
  }
  const shared = quote(opening, one);
  if (!shared) {
    return invalid;
  }
  const { numerator, denominator } = divide(previous.value, shared.value);
  let a = numerator;
  let b = denominator;
  while (b) {
    [a, b] = [b, a % b];
  }
  const scale = { numerator: numerator / a, denominator: denominator / a };
  if (scale.numerator > scaleLimit || scale.denominator > scaleLimit) {
    return extreme;
  }
  return { scale, rebased: previous.netValue !== shared.netValue };
}

function percent({ numerator, denominator }: Ratio) {
  const value = new Money((numerator * 100n).toString())
    .div(denominator.toString())
    .toSignificantDigits(80);
  if (!value.isFinite() || Math.abs(value.e) > 300) {
    return;
  }
  return value.toString();
}

// A portfolio-wide limit cannot be applied to individual accounts. Only
// the explicit per-account form enters arithmetic. Preserve other prose.
const fullWidth = /[０-９％．　]/gu;
const riskPattern =
  /^(?:单个?|每个|各)账户(?:的)?最大回撤 *(?:不超过|不得超过|最多|不高于|上限为?) *(?<pct>(?:100|0|[1-9]\d?)(?:\.\d{1,2})?) *%。?$/u;
export function accountDrawdownLimit(input?: string): string | null {
  const digits = riskPattern.exec(
    (input ?? "").trim().replaceAll(fullWidth, (c) => c.normalize("NFKC"))
  )?.groups?.pct;
  if (!digits || new Money(digits).gt(100)) {
    return null;
  }
  return new Money(digits).toString();
}

function measure(quotes: Quote[], note: string, preference?: string): Curve {
  const [start] = quotes;
  if (!start || quotes.length < 2) {
    return empty("至少需要两个有效的净值记录才能计算收益和回撤。");
  }
  let peak = start;
  let max = zero;
  let drawdown: Curve["drawdown"] = null;
  const points: Point[] = [];
  for (const current of quotes) {
    const change = divide(current.value, start.value);
    const relative = divide(current.value, peak.value);
    const { date: day, netValue } = current;
    let loss = zero;
    if (relative.numerator >= relative.denominator) {
      if (drawdown && !drawdown.recovery) {
        drawdown.recovery = day;
      }
      peak = current;
    } else {
      loss = {
        numerator: relative.denominator - relative.numerator,
        denominator: relative.denominator,
      };
      if (loss.numerator * max.denominator > max.numerator * loss.denominator) {
        max = loss;
        drawdown = { peak: peak.date, trough: day, recovery: null };
      }
    }
    const returnPct = percent({
      numerator: change.numerator - change.denominator,
      denominator: change.denominator,
    });
    const drawdownPct = percent(loss);
    if (!(returnPct && drawdownPct)) {
      return empty(extreme);
    }
    points.push({ date: day, netValue, returnPct, drawdownPct });
  }
  const maxDrawdownPct = percent(max);
  if (!maxDrawdownPct) {
    return empty(extreme);
  }
  const result: Curve = { points, maxDrawdownPct, drawdown, note };
  const limit = accountDrawdownLimit(preference);
  if (limit !== null) {
    // Compare integer ratios before rounding the displayed percentage.
    const basisPoints = BigInt(new Money(limit).times(100).toFixed(0));
    result.abovePersonalLimit =
      max.numerator * 10_000n > max.denominator * basisPoints;
  }
  return result;
}

function orderBooks(books: ThsHistoryAccount[], start: string, end: string) {
  const count = serial(end) - serial(start) + 1;
  if (count > 1200 || books.length !== count) {
    return missing;
  }
  const windows = books.map((book) => ({
    book,
    rows: [...book.daily].sort((a, b) => a.date.localeCompare(b.date)),
  }));
  const key = ({ rows }: Window) => rows[0]?.date ?? "";
  windows.sort((a, b) => key(a).localeCompare(key(b)));
  for (const [i, { book, rows }] of windows.entries()) {
    if (book.profitUnavailable) {
      return "净值日期超出所属月份，无法核实区间收益与回撤。";
    }
    if (!rows.some((row) => row.date >= start && row.date <= end)) {
      return missing;
    }
    if (
      rows.some(
        (row, j) =>
          !date.safeParse(row.date).success ||
          serial(row.date) !== serial(start) + i ||
          row.date === rows[j - 1]?.date
      )
    ) {
      return "净值日期重复、无效或超出应有月份，无法串联。";
    }
  }
  return windows;
}

function reference({ book, rows }: Window, start: string) {
  const prior = rows.filter((item) => item.date < start).at(-1);
  const row = prior ?? book.openingNav;
  if (!row) {
    return;
  }
  if (
    !prior &&
    (!date.safeParse(row.date).success ||
      serial(row.date) !== serial(start) - 1)
  ) {
    return broken;
  }
  return quote(row, one) ?? invalid;
}

function collect(windows: Window[], start: string, end: string) {
  const [first] = windows;
  if (!first) {
    return missing;
  }
  const anchor = reference(first, start);
  if (typeof anchor === "string") {
    return anchor;
  }
  const quotes: Quote[] = anchor ? [anchor] : [];
  let rebased = false;
  let scale = one;
  for (const [index, { book, rows }] of windows.entries()) {
    if (index > 0) {
      const adjusted = bridge(quotes.at(-1), book.openingNav);
      if (typeof adjusted === "string") {
        return adjusted;
      }
      ({ scale } = adjusted);
      rebased ||= adjusted.rebased;
    }
    for (const row of rows) {
      if (row.date < start || row.date > end) {
        continue;
      }
      const point = quote(row, scale);
      if (!point) {
        return invalid;
      }
      quotes.push(point);
    }
  }
  return { quotes, anchor, rebased };
}

/** Stitch one account's reported NAV observations. No inferred trading days
 * or asset-based proxies. The reference observation also anchors the chart. */
export function buildThsCurve(
  books: ThsHistoryAccount[],
  start: string,
  end: string,
  preference?: string
): Curve {
  if (
    !(date.safeParse(start).success && date.safeParse(end).success) ||
    start > end
  ) {
    return empty("请选择有效的起止日期。");
  }
  const windows = orderBooks(books, start, end);
  if (typeof windows === "string") {
    return empty(windows);
  }
  const identity = comparableWindows(
    windows.map(({ book }) => ({ start, end, books: [book] }))
  );
  if (typeof identity === "string") {
    return empty(identity);
  }
  const result = collect(windows, start, end);
  if (typeof result === "string") {
    return empty(result);
  }
  const { quotes, anchor, rebased } = result;
  const notes = [
    anchor
      ? `以区间前 ${anchor.date} 的净值为起点。`
      : "缺少区间前参考点，按区间内首条有效净值起算。",
  ];
  if (rebased) {
    notes.push(
      "跨月净值基准有变化，已按相同参考日的净值比值串联，保留原始净值。"
    );
  }
  if (!identity.currency) {
    notes.push("币种未知，仅按同一账户的净值指数计算。");
  }
  return measure(quotes, notes.join(""), preference);
}
