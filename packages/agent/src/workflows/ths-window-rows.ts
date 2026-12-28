import type { StoredThsMonth, ThsHistoryAccount } from "@milo/contracts";
import { thsTradeSide } from "@milo/domain";
import { z } from "zod";
import { itemMatches } from "./ths-contribution.js";
import { type Closing, endDay, rangeMonths } from "./ths-cycle-evidence.js";
import { knownSymbol } from "./ths-stock-evidence.js";

export interface WindowSource {
  end: string;
  months: StoredThsMonth[];
  side: "earlier" | "later" | "period";
  start: string;
}
export interface WindowSelection {
  account?: number | undefined;
  asset?: "stock" | "fund" | undefined;
  instrument?: "stock" | "fund" | undefined;
  market?: string | undefined;
  operation?: "买入" | "卖出" | "申购" | "赎回" | "买卖" | undefined;
  symbol?: string | undefined;
}
interface Source {
  account: number;
  book: ThsHistoryAccount;
  month: StoredThsMonth;
  side: WindowSource["side"];
  sourceAccount: number;
}
export interface WindowTrade extends Source {
  entry: number;
  row: ThsHistoryAccount["transactions"][number];
}
export interface WindowClosing extends Source {
  entry: number;
  row: Closing;
}
interface Result {
  closings: WindowClosing[];
  trades: WindowTrade[];
  warnings: string[];
}

type Instrument = Pick<
  NonNullable<ThsHistoryAccount["attribution"]>["items"][number],
  "market" | "type"
>;
interface Evidence {
  daily: Map<string, Instrument | null>;
  month: Instrument | null | undefined;
}
interface State {
  closings: WindowClosing[];
  identities: Set<string>;
  kinds: Set<string>;
  names: Set<string>;
  selection: WindowSelection;
  trades: WindowTrade[];
  warnings: Set<string>;
}

const date = z.iso.date();
const units = new Set(Intl.supportedValuesOf("currency"));
const transfer =
  /银证|银行.*转|转银行|转账|划转|转入|转出|入金|出金|存入|取出|存款|取款|结息|资金调拨/u;
const fundFill =
  /^(?:基金)?(?<fund>申购|赎回)(?:确认|成交)?$|^基金(?<trade>买入|卖出)(?:确认|成交)?$/u;
const ambiguous =
  "同一代码对应不同名称、市场或品种，无法唯一定位。请核对证券和账户序号。";
const missingAccount = "部分月份缺少所选账户，记录可能不完整。";
const missingInstrument = "部分记录无法确认市场或品种，已略过。";

export function operationMatches(
  operation: string,
  selected: WindowSelection["operation"]
) {
  if (!selected) {
    return !transfer.test(operation);
  }
  const fund = fundFill.exec(operation)?.groups;
  const side = thsTradeSide(operation) ?? fund?.fund ?? fund?.trade;
  return selected === "买卖" ? Boolean(side) : side === selected;
}

// The monthly transaction and closing rows do not carry a market or type.
// Use evidence for that account and code only. Multiple possible matches on
// the same date cannot be disambiguated by the user's preferred market.
function merge(previous: Instrument | null | undefined, row: Instrument) {
  if (previous === undefined) {
    return row;
  }
  return previous?.market === row.market && previous.type === row.type
    ? row
    : null;
}

function matches(identity: Instrument, selection: WindowSelection) {
  return (
    (!selection.market || identity.market === selection.market) &&
    itemMatches(identity.type, selection.instrument)
  );
}

function instrumentKey({ market, type }: Instrument) {
  return JSON.stringify([market, type]);
}

function track(state: State, book: ThsHistoryAccount, identity: Instrument) {
  // The requested label may exist only in another account's calendar.
  // Never redirect the question to an unrelated same-code transaction.
  if (state.selection.symbol && matches(identity, state.selection)) {
    state.identities.add(instrumentKey(identity));
    state.kinds.add(book.kind);
  }
}

function evidence(
  book: ThsHistoryAccount,
  within: (day: string) => boolean,
  state: State
) {
  const index = new Map<string, Evidence>();
  const { symbol, market, instrument } = state.selection;
  if (!(symbol || market || instrument)) {
    return index;
  }
  function get(code: string) {
    const item = index.get(code) ?? {
      daily: new Map<string, Instrument | null>(),
      month: undefined,
    };
    index.set(code, item);
    return item;
  }
  for (const row of book.attribution?.items ?? []) {
    if (symbol && symbol !== row.symbol) {
      continue;
    }
    const item = get(row.symbol);
    item.month = merge(item.month, row);
  }
  for (const day of book.attribution?.days ?? []) {
    if (!within(day.date)) {
      continue;
    }
    for (const row of day.items ?? []) {
      if (symbol && symbol !== row.symbol) {
        continue;
      }
      const item = get(row.symbol);
      item.daily.set(day.date, merge(item.daily.get(day.date), row));
      track(state, book, row);
    }
  }
  return index;
}

function accepts(
  state: State,
  book: ThsHistoryAccount,
  item: Evidence | undefined,
  stamp: string,
  row: Pick<Closing, "symbol" | "name">
) {
  const { selection, warnings } = state;
  if (selection.symbol && selection.symbol !== row.symbol) {
    return false;
  }
  const daily = item?.daily.get(stamp);
  const identity = daily === undefined ? item?.month : daily;
  // A single conflicting market/type on the monthly record makes even an
  // apparently unique date unsafe. Never choose whichever fits the filter.
  if (daily && item?.month && !merge(item.month, daily)) {
    warnings.add(missingInstrument);
    return false;
  }
  if (
    identity === null ||
    (!identity &&
      (selection.market || (selection.instrument && book.kind !== "fund")))
  ) {
    warnings.add(missingInstrument);
    return false;
  }
  if (
    identity ? !matches(identity, selection) : selection.instrument === "stock"
  ) {
    return false;
  }
  if (selection.symbol) {
    state.kinds.add(book.kind);
    if (identity) {
      state.identities.add(instrumentKey(identity));
    }
    if (row.name) {
      state.names.add(row.name);
    }
  }
  return true;
}

function collect(state: State, source: Source, window: WindowSource) {
  const { book, month } = source;
  const within = (stamp: string) =>
    stamp.startsWith(month.month) &&
    stamp <= month.through &&
    stamp >= window.start &&
    stamp <= window.end;
  const index = evidence(book, within, state);
  const accept = (row: WindowTrade["row"] | Closing, stamp: string) =>
    accepts(state, book, index.get(row.symbol ?? ""), stamp, row);
  book.transactions.forEach((row, i) => {
    if (
      !(
        within(row.date) &&
        operationMatches(row.operation, state.selection.operation)
      )
    ) {
      return;
    }
    if (
      book.kind === "stock" &&
      thsTradeSide(row.operation) &&
      !knownSymbol(row.symbol)
    ) {
      state.warnings.add(
        "有买卖流水缺少代码，无法归入具体证券。请在原月报中核对全部流水。"
      );
    }
    if (!(row.symbol || row.name)) {
      return;
    }
    if (accept(row, row.date)) {
      state.trades.push({ ...source, entry: i + 1, row });
    }
  });
  book.cleared?.forEach((row, i) => {
    if (within(row.closeDate) && accept(row, row.closeDate)) {
      state.closings.push({ ...source, entry: i + 1, row });
    }
  });
}

function selectedMonths(window: WindowSource, revisions: Map<string, string>) {
  const { start, end, months } = window;
  if (
    !(
      date.safeParse(start).success &&
      date.safeParse(end).success &&
      start <= end
    )
  ) {
    return "请指定有效的查询区间。";
  }
  const first = start.slice(0, 7);
  const last = end.slice(0, 7);
  const saved = new Map<string, StoredThsMonth>();
  for (const month of months) {
    if (month.month < first || month.month > last) {
      continue;
    }
    const prior = revisions.get(month.month);
    if (prior && prior !== month.revision) {
      return "同一月份的月报版本不一致，请重新查询。";
    }
    revisions.set(month.month, month.revision);
    saved.set(month.month, month);
  }
  const keys = rangeMonths(first, last);
  if (keys.length > 1200) {
    return "查询跨度过长，请缩短日期范围。";
  }
  return { saved, keys, last };
}

function requestedMonths(windows: WindowSource[], warnings: Set<string>) {
  const sources: {
    window: WindowSource;
    month: StoredThsMonth;
    ordinals: Map<string, number>;
  }[] = [];
  const revisions = new Map<string, string>();
  for (const window of windows) {
    const selected = selectedMonths(window, revisions);
    if (typeof selected === "string") {
      return selected;
    }
    const { saved, keys, last } = selected;
    for (const key of keys) {
      const month = saved.get(key);
      if (!month || month.through < (key === last ? window.end : endDay(key))) {
        warnings.add("缺少完整月报，仅列已同步的记录。");
      }
      if (month) {
        const ordinals = new Map(
          month.accounts.map((book, i) => [book.externalId, i + 1])
        );
        if (ordinals.size !== month.accounts.length) {
          return "月报账户重复，无法定位原始记录。";
        }
        sources.push({ window, month, ordinals });
      }
    }
  }
  return sources;
}

function recordCurrency(
  book: ThsHistoryAccount,
  seen: Set<string>,
  warnings: Set<string>
) {
  const currency = book.currency?.trim().toUpperCase();
  if (!(currency && units.has(currency))) {
    warnings.add("部分账户币种未知，金额按原记录列示。");
    return;
  }
  seen.add(currency);
  if (seen.size > 1) {
    warnings.add("同一账户的月报币种不一致，金额不可合并。");
  }
}

function bySource(
  a: WindowTrade | WindowClosing,
  b: WindowTrade | WindowClosing
) {
  const first = "date" in a.row ? a.row.date : a.row.closeDate;
  const second = "date" in b.row ? b.row.date : b.row.closeDate;
  return (
    second.localeCompare(first) || a.account - b.account || a.entry - b.entry
  );
}

function selectedAccounts(
  directory: StoredThsMonth,
  { account, asset, symbol, market }: WindowSelection
) {
  if (symbol?.trim() === "" || market?.trim() === "") {
    return "请指定有效的证券代码和市场。";
  }
  if (account !== undefined && !directory.accounts[account - 1]) {
    return "请指定有效的账户序号。";
  }
  if (account && asset && directory.accounts[account - 1]?.kind !== asset) {
    return "账户类型与序号不符。";
  }
  const accounts = new Map<string, number>();
  const seen = new Set<string>();
  for (const [i, book] of directory.accounts.entries()) {
    if (!book.externalId.trim() || seen.has(book.externalId)) {
      return "账户目录缺失或重复，无法定位。";
    }
    seen.add(book.externalId);
    if ((!account || i + 1 === account) && (!asset || asset === book.kind)) {
      accounts.set(book.externalId, i + 1);
    }
  }
  return accounts;
}

/** Raw references stay local. The presentation layer selects safe fields and
 * can link an entry back to its original month, account ordinal and row. */
export function windowRows(
  directory: StoredThsMonth,
  windows: WindowSource[],
  selection: WindowSelection
): Result | string {
  if (!windows.length) {
    return "请指定查询区间。";
  }
  const state: State = {
    selection,
    warnings: new Set(),
    trades: [],
    closings: [],
    identities: new Set(),
    names: new Set(),
    kinds: new Set(),
  };
  const accounts = selectedAccounts(directory, selection);
  if (typeof accounts === "string") {
    return accounts;
  }
  const sources = requestedMonths(windows, state.warnings);
  if (typeof sources === "string") {
    return sources;
  }
  for (const [id, index] of accounts) {
    const kind = directory.accounts[index - 1]?.kind;
    const currencies = new Set<string>();
    for (const { month, window, ordinals } of sources) {
      const sourceAccount = ordinals.get(id);
      const book = sourceAccount
        ? month.accounts[sourceAccount - 1]
        : undefined;
      if (!(sourceAccount && book) || book.kind !== kind) {
        state.warnings.add(missingAccount);
        continue;
      }
      recordCurrency(book, currencies, state.warnings);
      collect(
        state,
        {
          book,
          month,
          account: index,
          sourceAccount,
          side: window.side,
        },
        window
      );
    }
  }
  const { trades, closings, warnings, identities, names, kinds } = state;
  if (identities.size > 1 || names.size > 1 || kinds.size > 1) {
    return ambiguous;
  }
  return {
    trades: trades.sort(bySource),
    closings: closings.sort(bySource),
    warnings: [...warnings],
  };
}
