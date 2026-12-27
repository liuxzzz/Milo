import {
  type AllocationChart,
  allocationChartSchema,
  type LedgerAccount,
  type LedgerAccountList,
  type LedgerHolding,
} from "@milo/contracts";
import { Decimal } from "decimal.js";
import { buildAllocation } from "./allocation.js";
import {
  matchHoldingIssuer,
  namedIssuer,
  type SupportedIssuer,
  supportedIssuers,
} from "./issuers.js";
import { analyzePortfolio } from "./portfolio.js";

export interface HoldingIssuerSelection {
  chart: AllocationChart;
  rank: number;
}

export interface HoldingIssuerMatch {
  count: number;
  issuer: SupportedIssuer;
  symbols: string[];
}

export interface HoldingIssuerReport {
  funds: number;
  incomplete: number;
  matches: HoldingIssuerMatch[];
  unmatched: number;
}

interface Row {
  account: LedgerAccount;
  holding: LedgerHolding;
  ordinal: number;
}

const currencyCode = /^[A-Z]{3}$/u;
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d{1,3})?$/iu;
const marketPrefix = /^(?:SH|HK|TW)(?=\d)/u;
const separator = /[.:]/u;

function amount(value: string | null) {
  return value && value.length <= 80 && decimal.test(value)
    ? new Decimal(value)
    : null;
}

function identify({ account, holding }: Row) {
  const { quantity, marketValue } = holding;
  if (
    !amount(quantity ?? marketValue)?.gt(0) ||
    (marketValue !== null && !amount(marketValue)?.gte(0))
  ) {
    return null;
  }
  const issuer = matchHoldingIssuer(account, holding);
  if (!issuer) {
    return null;
  }
  // Only strip market qualifiers after verifying the entire original listing.
  const code = holding.symbol
    .normalize("NFKC")
    .trim()
    .toUpperCase()
    .replace(marketPrefix, "")
    .split(separator)
    .find((part) => namedIssuer(part) === issuer);
  const symbol = code === "981" || code === "0981" ? "00981" : code;
  return symbol ? { issuer, symbol } : null;
}

function currentItem(
  snapshot: LedgerAccountList,
  { chart, rank }: HoldingIssuerSelection
) {
  if (chart.importedAt !== snapshot.importedAt || !Number.isSafeInteger(rank)) {
    return;
  }
  const submitted = allocationChartSchema.safeParse(chart);
  if (!submitted.success) {
    return;
  }
  const { account, currency, offset, selected } = chart;
  const { allocationChart } = buildAllocation(snapshot, {
    account,
    currency,
    offset,
    selected,
  });
  // Parse both pages in schema order, independent of JSONB key ordering.
  const current = allocationChartSchema.safeParse(allocationChart);
  if (
    current.success &&
    JSON.stringify(current.data) === JSON.stringify(submitted.data)
  ) {
    return current.data.items.find((item) => item.rank === rank);
  }
}

function selectedRows(
  snapshot: LedgerAccountList,
  selection: HoldingIssuerSelection,
  rows: Row[]
) {
  const item = currentItem(snapshot, selection);
  if (!item) {
    return [];
  }
  const { chart, rank } = selection;
  if (chart.currency === "unknown") {
    const raw = rows.filter(
      ({ holding }) =>
        !currencyCode.test(holding.currency?.trim().toUpperCase() ?? "")
    )[rank - 1];
    return raw &&
      raw.ordinal === item.account &&
      raw.holding.symbol.trim() === item.symbol
      ? [raw]
      : [];
  }
  // A sanitized chart label can collide with another ticker. Verify the
  // unredacted position at this rank before collecting any of its lots.
  const accounts = snapshot.accounts.filter(
    (_, i) => !chart.account || chart.account === i + 1
  );
  const group = analyzePortfolio({ ...snapshot, accounts }).groups.find(
    (entry) => entry.currency === chart.currency
  );
  const position = group?.positions[rank - 1];
  if (position?.symbol !== item.symbol || position.fund !== item.fund) {
    return [];
  }
  return rows.filter(
    ({ account, holding }) =>
      account.externalId.startsWith("fund:") === item.fund &&
      holding.currency?.trim().toUpperCase() === chart.currency &&
      holding.symbol.trim().toUpperCase() === item.symbol
  );
}

function summarize(rows: Row[]): HoldingIssuerReport {
  const grouped = new Map<SupportedIssuer, HoldingIssuerMatch>();
  let funds = 0;
  let unmatched = 0;
  for (const row of rows) {
    if (row.account.externalId.startsWith("fund:")) {
      funds += 1;
      continue;
    }
    const match = identify(row);
    if (!match) {
      unmatched += 1;
      continue;
    }
    const { issuer, symbol } = match;
    const entry: HoldingIssuerMatch = grouped.get(issuer) ?? {
      issuer,
      symbols: [],
      count: 0,
    };
    entry.count += 1;
    if (!entry.symbols.includes(symbol)) {
      entry.symbols.push(symbol);
    }
    grouped.set(issuer, entry);
  }
  const matches = supportedIssuers.flatMap(
    (issuer) => grouped.get(issuer) ?? []
  );
  return { matches, funds, unmatched, incomplete: 0 };
}

/** Only verified public listings and aggregate coverage may leave this boundary. */
export function holdingIssuers(
  snapshot: LedgerAccountList,
  selection?: HoldingIssuerSelection
): HoldingIssuerReport {
  const empty = {
    matches: [],
    unmatched: selection ? 1 : 0,
    funds: 0,
    incomplete: 0,
  };
  if (snapshot.source !== "ths" || !snapshot.importedAt) {
    return empty;
  }
  const rows: Row[] = [];
  let incomplete = 0;
  for (const [i, account] of snapshot.accounts.entries()) {
    if (selection?.chart.account && selection.chart.account !== i + 1) {
      continue;
    }
    if (!account.holdingsImported) {
      incomplete += 1;
      continue;
    }
    for (const holding of account.holdings) {
      rows.push({ account, ordinal: i + 1, holding });
    }
  }
  if (!selection) {
    return { ...summarize(rows), incomplete };
  }
  const selected = selectedRows(snapshot, selection, rows);
  const report = summarize(selected);
  if (report.funds) {
    return { ...report, incomplete };
  }
  const accounts = new Set(selected.map(({ account }) => account.externalId));
  if (
    report.matches.length !== 1 ||
    report.unmatched ||
    accounts.size !== selected.length
  ) {
    return { ...empty, incomplete, unmatched: selected.length || 1 };
  }
  return { ...report, incomplete };
}
