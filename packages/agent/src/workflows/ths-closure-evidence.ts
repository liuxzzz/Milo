import {
  type ReviewScope,
  type StoredThsMonth,
  type ThsHistoryAccount,
  thsMonthKey,
} from "@milo/contracts";
import {
  compareThsClosures,
  thsCurrencyCode,
  traceThsQuantity,
} from "@milo/domain";
import {
  type ClosingTarget,
  type CycleEvidence,
  collectCycle,
  endDay,
  rangeMonths,
  staleHistory,
} from "./ths-cycle-evidence.js";
import type { PeriodTurn } from "./ths-period-review.js";

type Scope = Extract<ReviewScope, { kind: "ths" }>;
export type ClosureScope = NonNullable<Scope["closures"]>;
export interface Anchor {
  account: number;
  cycleNumber?: number | undefined;
  index: number;
  month: string;
  pinned?: StoredThsMonth[];
  revision: string;
  step?: number | undefined;
  versions?: string[] | undefined;
}
interface RecordSource {
  month: StoredThsMonth;
  target: ClosingTarget;
}
export interface Group extends RecordSource {
  evidence: CycleEvidence;
}
const ambiguous = "同一证券存在重叠的清仓记录，无法唯一定位每次清仓。";
const absent = "未找到连续完整的同一股票账户月报，请核对原账户及同步月份。";
const unknown = "清仓记录没有明确的证券代码或清仓次数，请重新同步清仓月。";
const placeholder = /^(?:-+|未知|无|null|n\/a|unknown)$/iu;

function knownSymbol(symbol: string | null | undefined) {
  const code = symbol?.trim();
  return Boolean(code && !placeholder.test(code));
}

function startMonth(end: string, count: number) {
  const date = new Date(`${end}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + 1 - count);
  return date.getUTCFullYear() < 0 ? "0000-01" : date.toISOString().slice(0, 7);
}

function pinnedVersions(turn: PeriodTurn, a: Anchor, prior?: ClosureScope) {
  // Overlapping windows, the selected month and the original replay can
  // each pin the same month. Never let a later pin replace an earlier one.
  const pins: Pick<StoredThsMonth, "month" | "revision">[] = [
    turn.data,
    a,
    ...(a.pinned ?? []),
  ];
  for (const versions of [a.versions, prior?.history.versions]) {
    if (!versions) {
      continue;
    }
    if (!versions.length || versions.length > 1200) {
      return;
    }
    const first = startMonth(a.month, versions.length);
    const keys = rangeMonths(first, a.month);
    if (keys.length !== versions.length) {
      return;
    }
    for (const [i, month] of keys.entries()) {
      const revision = versions[i];
      if (!revision) {
        return;
      }
      pins.push({ month, revision });
    }
  }
  const required = new Map<string, string>();
  for (const { month, revision } of pins) {
    if (required.has(month) && required.get(month) !== revision) {
      return;
    }
    required.set(month, revision);
  }
  return required;
}

async function snapshot(
  turn: PeriodTurn,
  a: Anchor,
  count: number,
  prior?: ClosureScope
) {
  const start = startMonth(a.month, count);
  const pinned = pinnedVersions(turn, a, prior);
  if (!pinned) {
    return staleHistory;
  }
  turn.signal.throwIfAborted();
  const rows = turn.readRange
    ? await turn.readRange(start, a.month)
    : [turn.data];
  turn.signal.throwIfAborted();
  const saved = new Map<string, StoredThsMonth>();
  for (const m of rows) {
    if (m.month < start || m.month > a.month) {
      continue;
    }
    if (saved.has(m.month)) {
      return "同一月份存在重复月报，无法核对清仓顺序。";
    }
    saved.set(m.month, m);
  }
  for (const [key, revision] of pinned) {
    if (
      start <= key &&
      key <= a.month &&
      saved.get(key)?.revision !== revision
    ) {
      return staleHistory;
    }
  }
  return saved;
}

function origin(months: Map<string, StoredThsMonth>, a: Anchor) {
  const month = months.get(a.month);
  const book = month?.accounts[a.account - 1];
  const closing = book?.cleared?.[a.index - 1];
  if (
    !(
      month &&
      book?.kind === "stock" &&
      book.externalId.trim() &&
      closing &&
      knownSymbol(closing.symbol) &&
      closing.cycleCount &&
      closing.closeDate.startsWith(month.month)
    )
  ) {
    return unknown;
  }
  return {
    month,
    target: { book, closing, account: a.account, index: a.index },
  };
}

async function materialize(
  turn: PeriodTurn,
  months: Map<string, StoredThsMonth>,
  source: RecordSource
) {
  const { target, month } = source;
  const evidence = await collectCycle(
    month,
    target,
    (first, last) =>
      Promise.resolve(
        rangeMonths(first, last).flatMap((key) => months.get(key) ?? [])
      ),
    turn.signal
  );
  return typeof evidence === "string" ? evidence : { ...source, evidence };
}

function cutoffOf(first: Group, a: Anchor, prior?: ClosureScope) {
  const { target, evidence } = first;
  if (a.versions && a.versions.length !== evidence.versions.length) {
    return staleHistory;
  }
  // An early cycle in a multi-cycle row may have closed months before the
  // row's final close. Its cutoff must not shorten the reconciliation span.
  if (
    prior &&
    (prior.account !== a.account ||
      prior.index !== a.index ||
      prior.history.end !== target.closing.closeDate)
  ) {
    return staleHistory;
  }
  const volume = traceThsQuantity(
    evidence.rows.map((r) => r.row),
    target.closing
  );
  if (!volume.ok) {
    return volume.reason;
  }
  const { cycles } = volume;
  const n = prior
    ? cycles.findIndex(
        (c) => evidence.rows[c.last - 1]?.row.date === prior.cutoff
      ) + 1
    : (a.cycleNumber ?? cycles.length);
  const { step, cycleNumber } = a;
  const index =
    step === undefined
      ? n
      : cycles.findIndex((c) => c.first <= step && c.last >= step) + 1;
  const segment = cycles[index - 1];
  const cutoff = segment && evidence.rows[segment.last - 1]?.row.date;
  if (
    !cutoff ||
    (cycleNumber !== undefined && index !== cycleNumber) ||
    (prior && cutoff !== prior.cutoff)
  ) {
    return staleHistory;
  }
  return { cutoff, count: index };
}

function accountOf(month: StoredThsMonth, externalId: string) {
  const index = month.accounts.findIndex((b) => b.externalId === externalId);
  const book = month.accounts[index];
  if (!book) {
    return;
  }
  if (
    book.kind !== "stock" ||
    month.accounts.some((b, i) => i !== index && b.externalId === externalId)
  ) {
    return "月报账户标识重复或账户类型发生变化，无法确认同一股票账户。";
  }
  if (!book.profitUnavailable && book.cleared) {
    return { book, account: index + 1 };
  }
}

function earlierRows(month: StoredThsMonth | undefined, first: Group) {
  if (
    !month ||
    (month.month !== first.month.month && month.through !== endDay(month.month))
  ) {
    return;
  }
  const { book, closing } = first.target;
  const source = accountOf(month, book.externalId);
  if (!source || typeof source === "string") {
    return source;
  }
  return source.book.cleared
    ?.flatMap((row, i) => {
      if (row.symbol !== closing.symbol || row.closeDate >= closing.closeDate) {
        return [];
      }
      return [
        {
          month,
          target: {
            ...source,
            closing: row,
            index: i + 1,
          },
        },
      ];
    })
    .sort((x, y) =>
      y.target.closing.closeDate.localeCompare(x.target.closing.closeDate)
    );
}

// All months between samples matter, including months with no closing. A
// missing month ends the contiguous sample; it cannot be skipped to fill N.
function candidates(
  months: Map<string, StoredThsMonth>,
  first: Group,
  start: string,
  needed: number
) {
  const selected: RecordSource[] = [];
  let oldest = first.target.closing.openDate.slice(0, 7);
  let boundary = first.target.closing.openDate;
  let remaining = needed;
  for (const key of rangeMonths(start, first.month.month).reverse()) {
    if (remaining <= 0) {
      break;
    }
    const rows = earlierRows(months.get(key), first);
    if (typeof rows === "string") {
      return rows;
    }
    if (!rows) {
      return { selected, oldest, gap: key };
    }
    if (key < oldest) {
      oldest = key;
    }
    for (const source of rows) {
      const c = source.target.closing;
      if (c.closeDate >= boundary) {
        return ambiguous;
      }
      if (!c.cycleCount) {
        return unknown;
      }
      selected.push(source);
      oldest = c.openDate.slice(0, 7);
      boundary = c.openDate;
      remaining -= c.cycleCount;
      if (remaining <= 0) {
        break;
      }
    }
  }
  return { selected, oldest, more: remaining > 0 };
}

interface Coverage {
  begin: string;
  end: string;
  groups: Group[];
  symbol: string;
}

// A cash transfer can legitimately have no instrument. Other unlabelled
// movements could change the position even if the known trades net to zero.
const cashOnly =
  /^(?:银证转账|银证转入|银证转出|银行转证券|证券转银行|入金|出金|存款|取款|结息|利息入账)$/u;
const zero = /^[+-]?0+(?:\.0*)?$/u;
function cashMovement(row: ThsHistoryAccount["transactions"][number]) {
  return (
    !row.name &&
    (row.quantity === null || zero.test(row.quantity)) &&
    cashOnly.test(row.operation)
  );
}

function checkLedger(
  account: ThsHistoryAccount,
  coverage: Coverage
): string | undefined {
  const { begin, end, groups, symbol } = coverage;
  if (
    account.cleared?.some(
      (c) => !knownSymbol(c.symbol) && c.closeDate >= begin && c.openDate <= end
    )
  ) {
    return "有清仓记录缺少证券代码，无法核对各段持仓。";
  }
  for (const row of account.transactions) {
    if (row.date < begin || row.date > end) {
      continue;
    }
    if (!(knownSymbol(row.symbol) || cashMovement(row))) {
      return "有证券流水缺少代码，无法核对各段持仓。";
    }
    if (
      row.symbol === symbol &&
      !groups.some(
        ({ target }) =>
          target.closing.openDate <= row.date &&
          row.date <= target.closing.closeDate
      )
    ) {
      return "两次持仓之间有无法归入清仓记录的同码流水，无法确认样本连续。";
    }
  }
}

function collectMarkets(
  account: ThsHistoryAccount,
  coverage: Coverage,
  markets: Set<string>
) {
  const { attribution } = account;
  if (!attribution) {
    return;
  }
  const record = (item: (typeof attribution.items)[number]) => {
    if (item.symbol === coverage.symbol) {
      markets.add(JSON.stringify([item.market, item.type]));
    }
  };
  attribution.items.forEach(record);
  for (const day of attribution.days) {
    if (day.date >= coverage.begin && day.date <= coverage.end) {
      day.items?.forEach(record);
    }
  }
}

function consistent(
  groups: Group[],
  months: StoredThsMonth[]
): string | undefined {
  const [first] = groups;
  const last = groups.at(-1);
  if (!(first?.target.closing.symbol && last)) {
    return absent;
  }
  const { book } = first.target;
  const markets = new Set<string>();
  const currencies = new Set<string>();
  const coverage = {
    begin: last.target.closing.openDate,
    end: first.target.closing.closeDate,
    symbol: first.target.closing.symbol,
    groups,
  };
  for (const month of months) {
    if (month.through < coverage.begin) {
      continue;
    }
    const source = accountOf(month, book.externalId);
    if (!source || typeof source === "string") {
      return source ?? absent;
    }
    const currency = thsCurrencyCode(source.book.currency);
    if (currency) {
      currencies.add(currency);
    }
    collectMarkets(source.book, coverage, markets);
    const issue = checkLedger(source.book, coverage);
    if (issue) {
      return issue;
    }
  }
  if (markets.size > 1) {
    return "同一代码存在市场或品种冲突，无法合并清仓。";
  }
  if (currencies.size > 1) {
    return "不同月份的账户币种不一致，无法比较盈亏。";
  }
}

async function assemble(
  turn: PeriodTurn,
  months: Map<string, StoredThsMonth>,
  first: Group,
  others: RecordSource[]
) {
  const rest = await Promise.all(
    others.map((source) => materialize(turn, months, source))
  );
  const groups = [first];
  for (const source of rest) {
    if (typeof source === "string") {
      return source;
    }
    groups.push(source);
  }
  return groups;
}

function price(groups: Group[], limit: number, cutoff: string) {
  return compareThsClosures(
    groups.map(({ target, evidence }) => ({
      closing: target.closing,
      currency: evidence.currency,
      rows: evidence.rows.map((r) => r.row),
    })),
    limit,
    cutoff
  );
}

function historySources(
  months: Map<string, StoredThsMonth>,
  first: string,
  last: string
) {
  const finalMonth = last.slice(0, 7);
  const sources: StoredThsMonth[] = [];
  for (const key of rangeMonths(first, finalMonth)) {
    const source = months.get(key);
    const needed = key === finalMonth ? last : endDay(key);
    if (!source?.through.startsWith(key) || source.through < needed) {
      return `缺少完整月报（${key}），无法核对清仓顺序。`;
    }
    sources.push(source);
  }
  return sources;
}

async function sample(
  turn: PeriodTurn,
  a: Anchor,
  limit: number,
  size: number,
  prior?: ClosureScope
) {
  const months = await snapshot(turn, a, size, prior);
  if (typeof months === "string") {
    return months;
  }
  const originRow = origin(months, a);
  if (typeof originRow === "string") {
    return originRow;
  }
  const start = startMonth(a.month, size);
  if (originRow.target.closing.openDate.slice(0, 7) < start) {
    return;
  }
  const first = await materialize(turn, months, originRow);
  if (typeof first === "string") {
    return first;
  }
  const focus = cutoffOf(first, a, prior);
  if (typeof focus === "string") {
    return focus;
  }
  const rows = candidates(months, first, start, limit - focus.count);
  if (typeof rows === "string") {
    return rows;
  }
  if (
    rows.oldest < start ||
    (rows.more && size < 1200 && start !== "0000-01")
  ) {
    return;
  }
  const sources = historySources(
    months,
    rows.oldest,
    first.target.closing.closeDate
  );
  if (typeof sources === "string") {
    return sources;
  }
  const groups = await assemble(turn, months, first, rows.selected);
  if (typeof groups === "string") {
    return groups;
  }
  const issue = consistent(groups, sources);
  if (issue) {
    return issue;
  }
  const result = price(groups, limit, focus.cutoff);
  if (typeof result === "string") {
    return result;
  }
  const history = {
    start: `${rows.oldest}-01`,
    end: first.target.closing.closeDate,
    versions: sources.map((m) => m.revision),
  };
  if (
    prior &&
    limit === prior.limit &&
    (history.start !== prior.history.start ||
      history.end !== prior.history.end ||
      prior.choices.length !== result.items.length)
  ) {
    return staleHistory;
  }
  return {
    groups,
    history,
    anchors: [turn.data, ...sources, ...(a.pinned ?? [])],
    gap: rows.gap,
    limit,
    ...result,
  };
}

// Expand only when the entire inspected prefix is present and insufficient.
// Each attempt replaces the snapshot, never appends data from a second read.
export async function closureEvidence(
  turn: PeriodTurn,
  a: Anchor,
  limit: number,
  prior?: ClosureScope
) {
  if (!thsMonthKey.safeParse(a.month).success) {
    return staleHistory;
  }
  if (!Number.isSafeInteger(limit) || limit < 2 || limit > 6) {
    return "请选择最近 2 到 6 次清仓进行比较。";
  }
  const initial = Math.max(
    12,
    prior?.history.versions.length ?? 0,
    a.versions?.length ?? 0
  );
  for (let count = initial; count <= 1200; count = Math.min(1200, count * 2)) {
    // biome-ignore lint/performance/noAwaitInLoops: only a continuous but short snapshot warrants a wider read
    const result = await sample(turn, a, limit, count, prior);
    if (result !== undefined) {
      return result;
    }
    if (count === 1200) {
      break;
    }
  }
  return "清仓持有期超出可核对的月报范围。";
}
export type ClosureEvidence = Exclude<
  Awaited<ReturnType<typeof closureEvidence>>,
  string
>;
