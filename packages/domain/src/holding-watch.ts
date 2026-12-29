import {
  changeExampleLimit,
  crossingExampleLimit,
  type HoldingChange,
  type HoldingWatchResult,
  type InvestmentPreferences,
  investmentRules,
  type LedgerAccount,
  type LedgerAccountList,
  type LedgerHolding,
  parseLedgerTime,
  type WatchCheck,
} from "@milo/contracts";
import { Decimal } from "decimal.js";
import { labelsFor } from "./allocation.js";
import { holdingLimitPercent, newlyOverLimit } from "./memory-limits.js";

interface Input {
  current: LedgerAccountList;
  previous: LedgerAccountList;
  profile: InvestmentPreferences | null;
}
const number = /^[+]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d{1,3})?$/iu;
const unknown = /^(?:-+|未知|无|未提供|null|n\/a|unknown)$/iu;
const currencies = new Set(Intl.supportedValuesOf("currency"));
type Label = ReturnType<typeof labelsFor>;

function amount(value: string | null) {
  if (!value || value.length > 80 || !number.test(value)) {
    return;
  }
  const units = new Decimal(value);
  return units.gt(0) ? units.toString() : undefined;
}
function currency(raw: string | null) {
  const value = raw?.trim().toUpperCase();
  if (!value || unknown.test(value)) {
    return null;
  }
  return currencies.has(value) ? value : undefined;
}
function rows(book: LedgerAccount) {
  const records = new Map<string, LedgerHolding>();
  if (!(book.holdingsImported && book.holdings.length)) {
    return;
  }
  const names = new Set<string>();
  for (const row of book.holdings) {
    const symbol = row.symbol.trim().toUpperCase();
    const name = row.name?.trim();
    if (
      !symbol ||
      unknown.test(symbol) ||
      records.has(symbol) ||
      (name && names.has(name))
    ) {
      return;
    }
    records.set(symbol, row);
    if (name) {
      names.add(name);
    }
  }
  return records;
}
function clock(book: LedgerAccount, imported: string | null) {
  const stamp = parseLedgerTime(book.sourceAsOf);
  if (!(imported && stamp) || stamp.time > Date.parse(imported)) {
    return;
  }
  return {
    ...stamp,
    label: stamp.dateOnly ? stamp.day : new Date(stamp.time).toISOString(),
  };
}
function ordered(
  before: ReturnType<typeof clock>,
  after: ReturnType<typeof clock>
) {
  if (!(before && after) || before.time >= after.time) {
    return;
  }
  if (before.day === after.day && (before.dateOnly || after.dateOnly)) {
    return;
  }
  return { from: before.label, to: after.label };
}
function identify(
  left: LedgerHolding | undefined,
  right: LedgerHolding | undefined
) {
  const only = left ?? right;
  if (!only) {
    return;
  }
  const before = left ? amount(left.quantity) : null;
  const after = right ? amount(right.quantity) : null;
  const unit = currency(only.currency);
  if (before === undefined || after === undefined || unit === undefined) {
    return;
  }
  const name = only.name?.trim() || null;
  if (left && right) {
    if (
      unit !== currency(right.currency) ||
      name !== (right.name?.trim() || null)
    ) {
      return;
    }
    if (!unit && (!name || unknown.test(name))) {
      return;
    }
  }
  return { before, after, unit, name };
}
interface Pair {
  account: number;
  book: LedgerAccount;
  current: LedgerAccountList;
  label: Label;
  old: LedgerAccount;
  previous: LedgerAccountList;
}
function compareAccount({
  account,
  old,
  book,
  previous,
  current,
  label,
}: Pair) {
  const time = ordered(
    clock(old, previous.importedAt),
    clock(book, current.importedAt)
  );
  const a = rows(old);
  const b = rows(book);
  const unit = currency(book.currency);
  if (
    !(time && a && b) ||
    unit === undefined ||
    unit !== currency(old.currency)
  ) {
    return;
  }
  const changes: HoldingChange[] = [];
  let weights = true;
  for (const code of new Set([...b.keys(), ...a.keys()])) {
    const left = a.get(code);
    const right = b.get(code);
    const match = identify(left, right);
    if (!match) {
      return;
    }
    if (!(match.unit && left && right)) {
      weights = false;
    }
    if (match.before === match.after) {
      continue;
    }
    // A listing on only one side is not a zero. The UI describes visibility
    // only, never a purchase, sale, open, or closed position.
    changes.push({
      account,
      ...time,
      symbol: label(code) ?? "已隐藏",
      name: label(match.name),
      currency: match.unit,
      before: match.before,
      after: match.after,
    });
  }
  return { changes, weights };
}
function strictest(profile: InvestmentPreferences | null) {
  let best: string | undefined;
  for (const rule of investmentRules(profile)) {
    const limit = holdingLimitPercent(rule);
    if (limit && (!best || new Decimal(limit).lt(best))) {
      best = limit;
    }
  }
  return best;
}
function skip(
  status: WatchCheck["status"],
  skipped: number,
  limit?: string
): HoldingWatchResult {
  return {
    check: {
      status,
      skipped,
      compared: 0,
      changes: 0,
      crossings: 0,
      limit: limit ? "unavailable" : "none",
    },
    changes: [],
    crossings: [],
  };
}
function directory(previous: LedgerAccountList, current: LedgerAccountList) {
  const books = new Map(previous.accounts.map((b) => [b.externalId, b]));
  const ids = new Set(current.accounts.map((b) => b.externalId));
  if (
    books.size !== previous.accounts.length ||
    ids.size !== current.accounts.length ||
    books.size !== ids.size
  ) {
    return;
  }
  if (
    current.accounts.some(
      (a) => !(a.externalId.trim() && books.has(a.externalId))
    )
  ) {
    return;
  }
  return books;
}
// A combined weight needs a common observation time for each currency.
// An identical ticker with conflicting labels cannot identify a single lot.
function coherentValues(snapshot: LedgerAccountList) {
  const times = new Map<string, string>();
  const names = new Map<string, string | null>();
  for (const book of snapshot.accounts) {
    const time = clock(book, snapshot.importedAt)?.label;
    for (const row of book.holdings) {
      const unit = currency(row.currency);
      if (!(unit && time) || (times.has(unit) && times.get(unit) !== time)) {
        return false;
      }
      times.set(unit, time);
      const id = JSON.stringify([
        unit,
        book.externalId.startsWith("fund:"),
        row.symbol.trim().toUpperCase(),
      ]);
      const name = row.name?.trim() || null;
      if (names.has(id) && (!name || names.get(id) !== name)) {
        return false;
      }
      names.set(id, name);
    }
  }
  return true;
}
function compare(
  { previous, current }: Input,
  books: Map<string, LedgerAccount>,
  label: Label
) {
  const changes: HoldingChange[] = [];
  let compared = 0;
  let weights = current.source === "ths";
  for (const [i, book] of current.accounts.entries()) {
    const old = books.get(book.externalId);
    if (!old) {
      continue;
    }
    if (
      !(old.holdings.length || book.holdings.length) &&
      book.holdingsImported &&
      old.holdingsImported
    ) {
      continue;
    }
    const pair = compareAccount({
      old,
      book,
      previous,
      current,
      label,
      account: i + 1,
    });
    if (!pair) {
      weights = false;
      continue;
    }
    compared += 1;
    weights &&= pair.weights;
    for (const row of pair.changes) {
      changes.push(row);
    }
  }
  return { compared, weights, changes };
}
export function checkHoldingChanges(input: Input): HoldingWatchResult {
  const { previous, current, profile } = input;
  const limit = strictest(profile);
  const total = current.accounts.length;
  if (!current.source || current.source !== previous.source) {
    return skip("source", total, limit);
  }
  if (
    !(
      previous.importedAt &&
      current.importedAt &&
      Date.parse(previous.importedAt) < Date.parse(current.importedAt)
    )
  ) {
    return skip("evidence", total, limit);
  }
  const books = directory(previous, current);
  if (!books) {
    return skip("directory", total, limit);
  }
  const label = labelsFor({
    ...current,
    accounts: [...previous.accounts, ...current.accounts],
  });
  const { compared, weights, changes } = compare(input, books, label);
  if (!compared) {
    return skip("evidence", total, limit);
  }
  const crossings =
    limit && weights && coherentValues(previous) && coherentValues(current)
      ? newlyOverLimit(previous, current, limit, label)
      : undefined;
  let state: WatchCheck["limit"] = "none";
  if (limit) {
    state = crossings ? "checked" : "unavailable";
  }
  return {
    check: {
      status: "compared",
      compared,
      skipped: total - compared,
      changes: changes.length,
      crossings: crossings?.length ?? 0,
      limit: state,
    },
    changes: changes.slice(0, changeExampleLimit),
    crossings: crossings?.slice(0, crossingExampleLimit) ?? [],
  };
}
