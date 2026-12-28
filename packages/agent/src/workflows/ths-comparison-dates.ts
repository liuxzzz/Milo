import { z } from "zod";
import type { Period } from "./review-period.js";
import { hasExplicitYear, parseThsPeriod, specifyYears } from "./ths-period.js";

interface ComparisonDates {
  earlier: Period;
  later: Period;
  text: string;
}
interface Part {
  index: number;
  period: (Period & { text: string }) | string;
}

// Capture the joins so words like 和 in a security name or a filter can be
// kept unless they actually connect two dates. 到 / 至 stay inside a range.
const join =
  /(?<join>对比(?:一下)?|比较(?:一下)?|相比(?:之下|较|于)?|相较于?|比起来?|比一比|(?<![a-z])vs\.?(?![a-z])|(?<![占配同环])比(?![亚特例率重值])|以及|和|与|跟)/giu;
const conjunction = /^(?:以及|和|与|跟|[、，,])$/u;
const comma = /(?<comma>[、，,])/u;
const implicit = /同比|环比|同期/u;
// In "这只的同期仓位" the dates are already given. Leave an implicit
// year-on-year comparison such as "今年与去年同期" unsupported.
const accompanying = /(?<=的)同期(?=仓位|持仓|交易流水|清仓记录)/u;
const leading = /^[\s，,、：:]*的?\s*/u;
const endsInCode = /\w$/u;
const startsInCode = /^\w/u;
const day = z.iso.date();
const hint = "请指定两个不重叠的日期或区间，例如「对比上周和本周的收益归因」。";

function periods(parts: string[], today: string, names?: readonly string[]) {
  const found: Part[] = [];
  let preceding: Period | undefined;
  for (let index = 0; index < parts.length; index += 2) {
    const part = parts[index] ?? "";
    const period = parseThsPeriod(part, today, names, preceding);
    if (period) {
      found.push({ index, period });
      if (typeof period !== "string" && hasExplicitYear(part)) {
        preceding = period;
      }
    }
  }
  return found;
}

function remaining(parts: string[], first: number, second?: number) {
  // An explicit comparison verb takes precedence over a conjunction in
  // the question, e.g. “本周盈利和亏损比上周变化多少”.
  const from = second === undefined ? 0 : first + 1;
  const to = second ?? first;
  const verb = parts.some(
    (word, i) => i % 2 === 1 && i >= from && i < to && !conjunction.test(word)
  );
  const connector = verb ? -1 : to - 1;
  if (verb && first === 2 && !(parts[0]?.trim() || parts[first])) {
    // “和上周相比，这周…” has a leading link and a comparison verb.
    parts[1] = "";
  }
  let text = "";
  for (const [i, word] of parts.entries()) {
    if (i % 2 === 1 && (i === connector || !conjunction.test(word))) {
      continue;
    }
    const rest = word.trim();
    const gap = endsInCode.test(text) && startsInCode.test(rest) ? " " : "";
    text += gap + rest;
  }
  return text.replace(leading, "");
}

function dates(period: Period) {
  return { start: period.start, end: period.end };
}

function ordered(a: Period, b: Period, today: string, text: string) {
  const [earlier, later] = a.start <= b.start ? [a, b] : [b, a];
  if (
    ![earlier, later].every(
      (p) =>
        day.safeParse(p.start).success &&
        day.safeParse(p.end).success &&
        p.start <= p.end &&
        p.end <= today
    ) ||
    earlier.end >= later.start
  ) {
    return hint;
  }
  return { earlier: dates(earlier), later: dates(later), text };
}

export function parseComparisonDates(
  q: string,
  today: string,
  prior?: Period,
  names?: readonly string[]
): ComparisonDates | string | undefined {
  const query = q.replace(accompanying, "");
  const words = query.split(join);
  if (words.length === 1 && !implicit.test(q)) {
    return;
  }
  const explicit = words.some(
    (word, i) => i % 2 === 1 && !conjunction.test(word)
  );
  // A comma alone does not request a comparison, but “对比本周、上周” does.
  const parts = explicit ? words.flatMap((word) => word.split(comma)) : words;
  const [first, second, extra] = periods(parts, today, names);
  if (!first) {
    return;
  }
  if (implicit.test(query) || extra || (query !== q && !second)) {
    return hint;
  }
  if (!(second || (prior && explicit))) {
    return;
  }
  const a = first.period;
  const b = second?.period ?? prior;
  if (b === specifyYears) {
    return b;
  }
  if (!b || typeof a === "string" || typeof b === "string") {
    return hint;
  }
  parts[first.index] = a.text;
  if (second && typeof second.period !== "string") {
    parts[second.index] = second.period.text;
  }
  return ordered(a, b, today, remaining(parts, first.index, second?.index));
}
