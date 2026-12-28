import type {
  ReviewScope,
  StoredThsMonth,
  ThsHistoryAccount,
} from "@milo/contracts";
import type { Period } from "./review-period.js";
import {
  endDay,
  type ReadThsRange,
  rangeMonths,
} from "./ths-cycle-evidence.js";

type Scope = Extract<ReviewScope, { kind: "ths" }>;
type Snapshot = NonNullable<Scope["period"]>;
export interface PeriodTurn {
  data: StoredThsMonth;
  dateLikeNames?: readonly string[];
  prior: Scope | undefined;
  readRange: ReadThsRange | undefined;
  signal: AbortSignal;
  today: string;
}

const stale = "相关月报已更新，请重新指定日期和查询范围。";
const monthLimit = 1200;

export function sameRange(a: Period, b: Period) {
  return a.start === b.start && a.end === b.end;
}

export async function readPeriodHistory(
  turn: PeriodTurn,
  range: Period,
  expected?: Snapshot
) {
  const { data, readRange, signal } = turn;
  const first = range.start.slice(0, 7);
  const last = range.end.slice(0, 7);
  const keys = rangeMonths(first, last);
  if (keys.length > monthLimit) {
    return "查询跨度过长，请缩短日期范围。";
  }
  const months =
    first === data.month && first === last
      ? [data]
      : ((await readRange?.(first, last)) ?? []);
  signal.throwIfAborted();
  const saved = new Map(months.map((m) => [m.month, m]));
  if (months.length !== saved.size) {
    return "同一月份存在重复月报，请重新同步后查询。";
  }
  if (
    data.month >= first &&
    data.month <= last &&
    saved.get(data.month)?.revision !== data.revision
  ) {
    return stale;
  }
  if (
    expected &&
    keys.some((key, i) => saved.get(key)?.revision !== expected.versions[i])
  ) {
    return stale;
  }
  const missing = keys.filter((key) => {
    const through = saved.get(key)?.through;
    return !through || through < (key === last ? range.end : endDay(key));
  });
  if (missing.length) {
    const list = missing.slice(0, 12).join("、");
    return `缺少完整月报（${list}${missing.length > 12 ? " 等" : ""}）。请在「本机复盘」中按月同步，再查询 ${range.start} 至 ${range.end}。`;
  }
  return keys.flatMap((key) => saved.get(key) ?? []);
}

// Keep the selected month's account numbers stable. Historical accounts not
// present in its directory follow them and have a period-specific number.
export function periodDirectory(
  data: StoredThsMonth,
  months: StoredThsMonth[],
  range: Period,
  ...others: Period[]
) {
  const within = (date: string) =>
    (date >= range.start && date <= range.end) ||
    others.some((other) => date >= other.start && date <= other.end);
  const ordered = new Map(
    data.accounts.map((account) => [account.externalId, account])
  );
  const sources = new Map<string, ThsHistoryAccount[]>();
  for (const month of months) {
    for (const account of month.accounts) {
      const id = account.externalId;
      ordered.set(id, account);
      const books = sources.get(id) ?? [];
      books.push(account);
      sources.set(id, books);
    }
  }
  // This index is used only for name resolution and ambiguity checks. All
  // arithmetic reads the original per-month books from sources.
  const accounts = [...ordered.values()].map((book) => {
    const books = sources.get(book.externalId) ?? [];
    const items = books.flatMap((b) => {
      const days = b.attribution?.days.filter((d) => within(d.date)) ?? [];
      // For legacy reports retain the monthly identifiers only to explain
      // why the selected security needs a new import. Never sum these values.
      if (days.some((d) => !d.items)) {
        return b.attribution?.items ?? [];
      }
      return days.flatMap((d) => d.items ?? []);
    });
    return {
      ...book,
      transactions: books.flatMap((b) =>
        b.transactions.filter((r) => within(r.date))
      ),
      cleared: books.flatMap(
        (b) => b.cleared?.filter((r) => within(r.closeDate)) ?? []
      ),
      attribution: { days: [], items, total: null },
    };
  });
  return { lookup: { ...data, accounts }, sources };
}

// The directory also contains accounts from the selected month. They
// reserve their numbers but do not establish presence in a historical range.
export function accountsInRange(
  directory: ReturnType<typeof periodDirectory>,
  scope: Scope
) {
  return directory.lookup.accounts.flatMap((account, index) => {
    const number = index + 1;
    const books = directory.sources.get(account.externalId);
    if (
      (scope.account && scope.account !== number) ||
      (scope.asset && scope.asset !== account.kind) ||
      !(books || scope.account)
    ) {
      return [];
    }
    return [{ account, number, books: books ?? [] }];
  });
}

export function missingAccountRecords(
  months: StoredThsMonth[],
  externalId: string
) {
  const missing = months.filter(
    (month) => !month.accounts.some((a) => a.externalId === externalId)
  );
  const list = missing
    .slice(0, 12)
    .map((m) => m.month)
    .join("、");
  return `${list}${missing.length > 12 ? " 等" : ""} 的月报中没有该账户记录，无法核实整个区间的盈亏，不按零计算。`;
}

export interface PeriodEvidence {
  directory: ReturnType<typeof periodDirectory>;
  months: StoredThsMonth[];
}

// Read a single consistent snapshot. Only the requested windows supply
// evidence and security labels, even when intervening months are present.
export async function readPeriodWindows(
  turn: PeriodTurn,
  ranges: Period[],
  expected?: Snapshot[]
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
  if (total > monthLimit) {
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
        expected?.[i] ?? (prior && sameRange(prior, period) ? prior : undefined)
      )
    )
  );
  const problems = results.flatMap((result, i) => {
    if (typeof result !== "string") {
      return [];
    }
    if (ranges.length === 1) {
      return [result];
    }
    const label = ranges.length === 2 ? ["前期", "后期"][i] : `第${i + 1}期`;
    return [`${label} · ${result}`];
  });
  if (problems.length) {
    return problems.join("\n\n");
  }
  const windows = results.filter((result) => typeof result !== "string");
  const months = [...new Map(windows.flat().map((m) => [m.month, m])).values()];
  return {
    directory: periodDirectory(data, months, start, ...rest),
    months,
    windows,
  };
}

export async function calendarMonth(turn: PeriodTurn, month: string) {
  if (month === turn.data.month) {
    return turn.data;
  }
  const matches = (await turn.readRange?.(month, month))?.filter(
    (m) => m.month === month
  );
  turn.signal.throwIfAborted();
  return matches?.length === 1 ? matches[0] : undefined;
}

// A number in a previous report refers only to that report's directory.
// Recreate the same ordered union, excluding months between disjoint windows.
export async function priorDirectory(
  turn: PeriodTurn,
  { directory: current, months }: PeriodEvidence,
  range?: Period,
  resolved?: PeriodEvidence
) {
  const { comparison, trend, calendar } = turn.prior ?? {};
  if (calendar) {
    // A calendar stores a single revision. It may be a partial month.
    const source =
      months.find((m) => m.month === calendar.month) ??
      (await calendarMonth(turn, calendar.month));
    if (source?.revision !== calendar.revision) {
      return stale;
    }
    return periodDirectory(turn.data, [source], {
      start: `${calendar.month}-01`,
      end: source.through,
    });
  }
  const period = turn.prior?.period ?? turn.prior?.curve;
  if (period && range && sameRange(range, period)) {
    return months.some((m, i) => m.revision !== period.versions[i])
      ? stale
      : current;
  }
  const pinned =
    trend?.periods ??
    (comparison && [comparison.earlier, comparison.later]) ??
    (period && [period]);
  if (!pinned) {
    return current;
  }
  const previous = resolved ?? (await readPeriodWindows(turn, pinned, pinned));
  if (typeof previous === "string") {
    return previous;
  }
  // Both reads must agree on any month shared by the two reports.
  const versions = new Map(previous.months.map((m) => [m.month, m.revision]));
  if (
    months.some(
      (m) => versions.has(m.month) && versions.get(m.month) !== m.revision
    )
  ) {
    return stale;
  }
  return previous.directory;
}
