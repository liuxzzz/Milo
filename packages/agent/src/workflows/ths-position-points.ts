import { isDeepStrictEqual } from "node:util";
import {
  type LedgerAccountList,
  type LedgerHolding,
  ledgerAccountSchema,
  parseLedgerTime,
  type ThsHistoryAccount,
} from "@milo/contracts";
import { Decimal, thsCurrencyCode } from "@milo/domain";
import { z } from "zod";
import { positionInstrumentKey } from "./ths-contribution.js";
import { rangeMonths } from "./ths-cycle-evidence.js";
import { mainlandMarket, mainlandStock } from "./ths-stock-evidence.js";

interface Selection {
  books: ThsHistoryAccount[];
  end: string;
  snapshots: LedgerAccountList[];
  start: string;
  strictBoundaries?: boolean;
  symbol: string;
  through: string;
}

export interface TimedPoint {
  asOf: string | null;
  importedAt: string;
  point: {
    currency: string | null;
    holding: LedgerHolding | null;
    totalAsset?: string;
  };
}

interface Points {
  closing?: TimedPoint;
  latest?: TimedPoint;
  notes: string[];
  opening?: TimedPoint;
}

const date = z.iso.date();
const instant = z.iso.datetime({ offset: true });
const dayMs = 86_400_000;

// An import bounds what could have been observed. It never supplies a source day.
function sourceTime(raw: string | null, importedAt: string) {
  const stamp = parseLedgerTime(raw);
  const imported = Date.parse(importedAt);
  if (!(stamp && stamp.time <= imported)) {
    return;
  }
  const { day, time, dateOnly, close } = stamp;
  return { day, closed: (dateOnly ? imported : time) >= close };
}

// Calendar labels can be shortened, but market and type must agree.
function addInstruments(
  book: ThsHistoryAccount,
  symbol: string,
  instruments: Map<string, string>
) {
  const report = book.attribution;
  if (!report) {
    return;
  }
  for (const items of [report.items, ...report.days.map((d) => d.items)]) {
    for (const row of items ?? []) {
      if (row.symbol === symbol) {
        instruments.set(positionInstrumentKey(row), row.market);
      }
    }
  }
}

// A security without transactions can be known only from snapshots. Bind
// its name before interpreting a missing code as a zero holding.
function snapshotName(
  accounts: ReturnType<typeof readAccount>[],
  symbol: string
) {
  for (const source of accounts) {
    const rows = source?.account.holdings.filter((h) => h.symbol === symbol);
    const name = rows?.[0]?.name;
    if (name && rows?.length === 1) {
      return name;
    }
  }
}

function security(
  books: ThsHistoryAccount[],
  symbol: string,
  accounts: ReturnType<typeof readAccount>[]
) {
  const names = new Set<string>();
  const others = new Set<string>();
  const instruments = new Map<string, string>();
  for (const book of books) {
    for (const row of [...book.transactions, ...(book.cleared ?? [])]) {
      if (row.name && row.symbol) {
        (row.symbol === symbol ? names : others).add(row.name);
      }
    }
    addInstruments(book, symbol, instruments);
  }
  const [name = snapshotName(accounts, symbol)] = names;
  if (names.size > 1 || instruments.size > 1 || (name && others.has(name))) {
    return;
  }
  // An explicit market always takes precedence over a code pattern.
  const [market] = instruments.values();
  const mainland =
    market === undefined
      ? mainlandStock.test(symbol)
      : mainlandMarket.test(market);
  return { symbol, name, mainland };
}

function readAccount(snapshot: LedgerAccountList, id: string) {
  const { importedAt, source } = snapshot;
  if (
    !(source === "ths" && importedAt && instant.safeParse(importedAt).success)
  ) {
    return;
  }
  const accounts = snapshot.accounts.filter((a) => a.externalId === id);
  const [account] = accounts;
  if (!account?.holdingsImported || accounts.length !== 1) {
    return;
  }
  return { account, importedAt };
}

function readSnapshot(
  source: ReturnType<typeof readAccount>,
  target: { name: string | undefined; symbol: string },
  strictBoundaries: boolean
) {
  if (!source) {
    return;
  }
  const { account, importedAt } = source;
  const { holdings, totalAsset, currency, sourceAsOf } = account;
  const matches = holdings.filter((h) => h.symbol === target.symbol);
  const holding = matches[0] ?? null;
  const name = target.name ?? holding?.name;
  const ambiguous =
    matches.length > 1 ||
    (target.name && holding?.name && target.name !== holding.name) ||
    (name &&
      holdings.some((h) => h.name === name && h.symbol !== target.symbol));
  if (ambiguous && !strictBoundaries) {
    return;
  }
  const time = sourceTime(sourceAsOf, importedAt);
  const value: TimedPoint = {
    importedAt,
    asOf: time ? sourceAsOf : null,
    point: {
      currency,
      holding,
      ...(totalAsset === undefined ? {} : { totalAsset }),
    },
  };
  return { time, value, ambiguous };
}

function sameAsset(total: string | undefined, evidence: string[]) {
  if (
    !(
      total &&
      evidence.length &&
      ledgerAccountSchema.shape.totalAsset.safeParse(total).success
    )
  ) {
    return false;
  }
  const asset = new Decimal(total);
  return evidence.every(
    (raw) =>
      ledgerAccountSchema.shape.totalAsset.safeParse(raw).success &&
      asset.eq(raw)
  );
}

function normalizedAmount(raw: string | null) {
  return raw && ledgerAccountSchema.shape.totalAsset.safeParse(raw).success
    ? new Decimal(raw).toString()
    : raw;
}

function currencyKey(raw: string | null) {
  // Never equate an unrecognized nonempty marker with a missing one.
  return thsCurrencyCode(raw) ?? (raw?.trim() || null);
}

// Only quantity and market value are scale-independent. The number of
// decimal places in a quoted cost determines how the replay is rounded.
function comparableHolding(holding: LedgerHolding | null) {
  return (
    holding && {
      ...holding,
      currency: currencyKey(holding.currency),
      quantity: normalizedAmount(holding.quantity),
      marketValue: normalizedAmount(holding.marketValue),
    }
  );
}

function boundary(
  snapshots: ReturnType<typeof readSnapshot>[],
  book: ThsHistoryAccount,
  day: string,
  monthly: string | null | undefined,
  notes: string[]
) {
  const assets = book.daily.flatMap((d) =>
    d.date === day && d.asset !== null ? [d.asset] : []
  );
  if (monthly !== null && monthly !== undefined) {
    assets.push(monthly);
  }
  const matched = snapshots.flatMap((snapshot) =>
    snapshot?.time?.closed &&
    snapshot.time.day === day &&
    sameAsset(snapshot.value.point.totalAsset, assets)
      ? [snapshot]
      : []
  );
  const first = matched[0]?.value;
  if (!first) {
    return;
  }
  // Check all observations of this balance before choosing a snapshot.
  // Filtering out a currency mismatch could silently reuse an older import.
  const currencies = new Set(
    matched.map(({ value }) => currencyKey(value.point.currency))
  );
  const missing = currencies.delete(null);
  for (const raw of [book.currency, book.statementCurrency ?? null]) {
    const reported = currencyKey(raw);
    if (reported) {
      currencies.add(reported);
    }
  }
  if (currencies.size > 1) {
    notes.push(`${day} 的账户币种记录冲突，无法核实当日收盘持仓。`);
    return;
  }
  const holding = comparableHolding(first.point.holding);
  if (
    matched.some(
      ({ ambiguous, value }) =>
        ambiguous ||
        !isDeepStrictEqual(holding, comparableHolding(value.point.holding))
    )
  ) {
    return;
  }
  // Identical positions still support quantity checks. A missing account
  // currency cannot be supplied by the report or another matching import.
  return missing
    ? { ...first, point: { ...first.point, currency: null } }
    : first;
}

export function selectPositionPoints(input: Selection): Points {
  const { books, snapshots, symbol, start, end, through } = input;
  const [first] = books;
  const last = books.at(-1);
  if (
    !(first && last && symbol.trim()) ||
    first.externalId.startsWith("fund:") ||
    !first.externalId.trim() ||
    books.some((b) => b.kind !== "stock" || b.externalId !== first.externalId)
  ) {
    return { notes: ["未确认各月对应同一股票账户，未关联持仓。"] };
  }
  const accounts = snapshots.map((s) => readAccount(s, first.externalId));
  const target = security(books, symbol, accounts);
  if (!target) {
    return { notes: ["证券名称、代码、市场或品种存在冲突，未关联持仓。"] };
  }
  const reads = accounts.map((source) =>
    readSnapshot(source, target, input.strictBoundaries ?? false)
  );
  const result: Points = { notes: [] };
  // The first slot is the current import, even if it is CSV or incomplete.
  if (reads[0] && !reads[0].ambiguous) {
    result.latest = reads[0].value;
  }
  if (
    ![start, end, through].every((d) => date.safeParse(d).success) ||
    start > end ||
    end > through ||
    end.slice(0, 7) !== through.slice(0, 7) ||
    books.length !== rangeMonths(start.slice(0, 7), end.slice(0, 7)).length
  ) {
    result.notes.push("月报未覆盖所查区间，未关联历史持仓。");
    return result;
  }
  if (!target.mainland) {
    result.notes.push(
      "无法按境内股票收盘时点核实该市场的历史持仓，仅列区间买卖和可用的最新快照。"
    );
    return result;
  }
  const before = new Date(Date.parse(start) - dayMs).toISOString().slice(0, 10);
  const opening = boundary(
    reads,
    first,
    before,
    start.endsWith("-01") ? first.cash?.startAsset : null,
    result.notes
  );
  const closing = boundary(
    reads,
    last,
    end,
    end === through ? last.cash?.endAsset : null,
    result.notes
  );
  if (opening) {
    result.opening = opening;
  }
  if (closing) {
    result.closing = closing;
  }
  if (!(opening && closing)) {
    result.notes.push(
      "仅采用时点和账户总资产均与日记录或月报边界吻合的持仓快照。"
    );
  }
  return result;
}
