import type { HoldingCrossing, LedgerAccountList } from "@milo/contracts";
import { Decimal } from "decimal.js";
import { labelsFor, scopedHoldings } from "./allocation.js";
import type { PortfolioReport } from "./portfolio.js";

interface HoldingLimitGroup {
  currency: string;
  largest: {
    name: string | null;
    symbol: string;
    weightPercent: string;
  } | null;
  over: number;
  status: "within" | "over" | "unknown";
  total: number;
}

export interface HoldingLimitCheck {
  groups: HoldingLimitGroup[];
  limit: string;
}

const wide = /[０-９．％　]/gu;
const rule =
  /^ *单[只项]持仓(?:占比)? *(?:不超过|上限) *(?<limit>(?:0|[1-9]\d{0,2})(?:\.\d{1,2})?) *%[。]? *$/u;

/** A clause inside a longer rule has no independent meaning. */
export function holdingLimitPercent(criterion: string): string | null {
  const text = criterion.replace(wide, (char) => char.normalize("NFKC"));
  const value = rule.exec(text)?.groups?.limit;
  if (!value) {
    return null;
  }
  const limit = new Decimal(value);
  return limit.gt(0) && limit.lte(100) ? limit.toString() : null;
}

type Group = PortfolioReport["groups"][number];
// The allocation parser allows up to 80 characters and exponents from -999
// to +999. Retain the full range when adding lots and multiplying by the cap.
const Exact = Decimal.clone({ precision: 2200 });

function key(currency: string, fund: boolean, symbol: string) {
  return JSON.stringify([currency, fund, symbol]);
}

function originalValues(snapshot: LedgerAccountList, groups: Group[]) {
  // Only groups validated by the allocation report have usable source amounts.
  const usable = new Set(
    groups.filter((g) => g.total !== null).map((g) => g.currency)
  );
  const amounts = new Map<string, Decimal>();
  for (const account of snapshot.accounts) {
    if (!account.holdingsImported) {
      continue;
    }
    const fund = account.externalId.startsWith("fund:");
    for (const row of account.holdings) {
      const currency = row.currency?.trim().toUpperCase();
      if (!(currency && usable.has(currency) && row.marketValue)) {
        continue;
      }
      const id = key(currency, fund, row.symbol.trim().toUpperCase());
      amounts.set(id, (amounts.get(id) ?? new Exact(0)).plus(row.marketValue));
    }
  }
  return amounts;
}

function weightPercent(value: Decimal, total: Decimal, limit: string) {
  const weight = value.times(100).div(total);
  const rounded = weight.toDecimalPlaces(Math.max(4, 1 - weight.e));
  if (rounded.cmp(limit) === weight.cmp(limit)) {
    return rounded.toFixed(rounded.decimalPlaces());
  }
  // Show the first differing digits when rounding would suggest equality.
  return weight.toDecimalPlaces(1 - weight.minus(limit).e).toString();
}

function unavailable(currency: string, total: number): HoldingLimitGroup {
  return { currency, total, status: "unknown", over: 0, largest: null };
}

function compare(
  group: Group,
  amounts: Map<string, Decimal>,
  limit: string,
  label: ReturnType<typeof labelsFor>
): HoldingLimitGroup {
  const { currency, positions } = group;
  const total = positions.length;
  const values: Decimal[] = [];
  let sum = new Exact(0);
  let leader: { item: Group["positions"][number]; value: Decimal } | undefined;
  for (const item of positions) {
    const value = amounts.get(key(currency, item.fund, item.symbol));
    if (!value) {
      return unavailable(currency, total);
    }
    sum = sum.plus(value);
    values.push(value);
    if (!leader || value.gt(leader.value)) {
      leader = { item, value };
    }
  }
  if (!(leader && sum.gt(0))) {
    return unavailable(currency, total);
  }
  const threshold = sum.times(limit);
  const over = values.filter((value) => value.times(100).gt(threshold)).length;
  return {
    currency,
    total,
    over,
    status: over ? "over" : "within",
    largest: {
      name: label(leader.item.name),
      symbol: label(leader.item.symbol) ?? "已隐藏",
      weightPercent: weightPercent(leader.value, sum, limit),
    },
  };
}

export function checkHoldingLimit(
  snapshot: LedgerAccountList,
  criterion: string
): HoldingLimitCheck | null {
  const limit = holdingLimitPercent(criterion);
  if (!limit) {
    return null;
  }
  if (snapshot.source !== "ths" || !snapshot.importedAt) {
    return { limit, groups: [] };
  }
  const { report, unknown } = scopedHoldings(snapshot);
  const amounts = originalValues(snapshot, report.groups);
  const label = labelsFor(snapshot);
  const groups = report.groups
    .filter(
      (group) =>
        group.total !== "0" ||
        group.positions.some((item) => item.quantity !== "0")
    )
    .map((group) => compare(group, amounts, limit, label))
    .sort((a, b) => a.currency.localeCompare(b.currency));
  if (unknown.length) {
    groups.push(unavailable("unknown", unknown.length));
  }
  return { limit, groups };
}

// A crossing needs the original unrounded amounts at both ends. The caller
// has already matched every position and the complete account directory.
function limitPositions(snapshot: LedgerAccountList) {
  const { report, unknown } = scopedHoldings(snapshot);
  if (unknown.length || report.warnings.length) {
    return;
  }
  const raw = originalValues(snapshot, report.groups);
  const result = new Map<
    string,
    {
      item: Group["positions"][number];
      currency: string;
      value: Decimal;
      total: Decimal;
    }
  >();
  for (const { currency, positions, total } of report.groups) {
    if (!total) {
      return;
    }
    const entries = positions.map((item) => {
      const id = key(currency, item.fund, item.symbol);
      return { id, item, value: raw.get(id) };
    });
    let sum = new Exact(0);
    for (const entry of entries) {
      if (!entry.value?.gt(0)) {
        return;
      }
      sum = sum.plus(entry.value);
    }
    for (const { item, id, value } of entries) {
      if (value) {
        result.set(id, { item, currency, value, total: sum });
      }
    }
  }
  return result;
}

export function newlyOverLimit(
  previous: LedgerAccountList,
  current: LedgerAccountList,
  limit: string,
  label: ReturnType<typeof labelsFor>
) {
  const prior = limitPositions(previous);
  const latest = limitPositions(current);
  if (!(prior && latest) || prior.size !== latest.size || !latest.size) {
    return;
  }
  const results: HoldingCrossing[] = [];
  for (const [id, { value, total, currency, item }] of latest) {
    const old = prior.get(id);
    if (!old) {
      return;
    }
    if (
      value.times(100).gt(total.times(limit)) &&
      old.value.times(100).lte(old.total.times(limit))
    ) {
      results.push({
        currency,
        fund: item.fund,
        name: label(item.name),
        symbol: label(item.symbol) ?? "已隐藏",
        before: weightPercent(old.value, old.total, limit),
        after: weightPercent(value, total, limit),
        limit,
      });
    }
  }
  return results;
}
