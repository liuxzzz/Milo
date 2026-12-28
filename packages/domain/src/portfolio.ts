import {
  allocationTargetSchema,
  type LedgerAccountList,
  type LedgerHolding,
} from "@milo/contracts";
import { Decimal } from "decimal.js";
import { thsCurrencyCode } from "./ths-cycle.js";

const Value = Decimal.clone({ precision: 64 });
// An 80-character input can carry an exponent from -999 to +999. Preserve
// the full sum before checking whether the result fits the chart contract.
const Exact = Decimal.clone({ precision: 2200 });
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d{1,3})?$/iu;
const magnitude = /^\d+(?:\.\d+)?(?:e[+-]?\d{1,4})?$/iu;

function read(value?: string | null) {
  return value && value.length <= 80 && decimal.test(value)
    ? new Value(value)
    : null;
}

// Aggregated and reformatted values can exceed the raw input limit, e.g.
// 9e999 + 1e999 = 1e+1000. Use the chart limits only after reading the lots.
function marketAmount(value: string | null) {
  return value && value.length <= 120 && magnitude.test(value)
    ? new Value(value)
    : null;
}

function sum(values: (Decimal | null)[]) {
  let result = new Exact(0);
  for (const value of values) {
    if (!value) {
      return null;
    }
    result = result.plus(value);
  }
  return result.toString().length <= 120 ? new Value(result) : null;
}

function percent(part: Decimal | null, total: Decimal | null) {
  return part && total?.gt(0) ? part.times(100).div(total).toFixed(2) : null;
}

function returns(value: Decimal | null, cost: Decimal | null) {
  const gain = value && cost ? value.minus(cost) : null;
  return {
    profit: gain?.toString() ?? null,
    profitPercent: percent(gain, cost),
  };
}

interface Lots {
  fund: boolean;
  name: string | null;
  rows: LedgerHolding[] | null;
  symbol: string;
}

function groupHoldings(snapshot: LedgerAccountList) {
  const currencies = new Map<string, Map<string, Lots>>();
  const warnings = new Set<string>();
  for (const account of snapshot.accounts) {
    if (!account.holdingsImported) {
      warnings.add("部分账户只有目录，缺少持仓明细。");
      continue;
    }
    const seen = new Set<Lots>();
    const fund = account.externalId.startsWith("fund:");
    for (const row of account.holdings) {
      const currency = row.currency?.trim().toUpperCase();
      const symbol = row.symbol.trim().toUpperCase();
      if (!(currency && symbol)) {
        warnings.add("已略过缺少币种或代码的持仓。");
        continue;
      }
      const positions = currencies.get(currency) ?? new Map<string, Lots>();
      currencies.set(currency, positions);
      // A fund and a stock may share the same numeric ticker in the same currency.
      const key = JSON.stringify([fund, symbol]);
      const lots = positions.get(key) ?? {
        fund,
        symbol,
        name: row.name,
        rows: [],
      };
      if (seen.has(lots)) {
        warnings.add("同一账户有重复代码，无法确定持仓明细。");
        lots.rows = null;
        continue;
      }
      seen.add(lots);
      lots.name ??= row.name;
      lots.rows?.push(row);
      positions.set(key, lots);
    }
  }
  return { currencies, warnings: [...warnings] };
}

function position({ fund, name, rows, symbol }: Lots) {
  const quantity = rows && sum(rows.map((row) => read(row.quantity)));
  const market =
    rows &&
    sum(
      rows.map((row) => {
        const value = read(row.marketValue);
        const units = read(row.quantity);
        if (!value?.gte(0) || (row.quantity !== null && !units?.gte(0))) {
          return null;
        }
        return units?.isZero() && !value.isZero() ? null : value;
      })
    );
  const basis =
    rows &&
    sum(
      rows.map((row) => {
        const cost = read(row.costBasis);
        return cost?.gte(0) && !(cost.gt(0) && read(row.quantity)?.isZero())
          ? cost
          : null;
      })
    );
  return {
    fund,
    name,
    symbol,
    quantity: quantity?.toString() ?? null,
    marketValue: market?.toString() ?? null,
    costBasis: basis?.toString() ?? null,
    ...returns(market, basis),
  };
}

function summarize(
  currency: string,
  lots: Map<string, Lots>,
  complete: boolean
) {
  const holdings = [...lots.values()]
    .map(position)
    .sort(
      (a, b) =>
        new Value(b.marketValue ?? -1).cmp(a.marketValue ?? -1) ||
        a.symbol.localeCompare(b.symbol)
    );
  const total = complete
    ? sum(holdings.map((item) => marketAmount(item.marketValue)))
    : null;
  const cost = sum(holdings.map((item) => read(item.costBasis)));
  const largest = sum(
    holdings.slice(0, 3).map((item) => marketAmount(item.marketValue))
  );
  const positions = holdings.map((item) => ({
    ...item,
    weightPercent: percent(marketAmount(item.marketValue), total),
  }));
  const ranked = positions
    .filter((item) => item.profit !== null)
    .sort((a, b) => new Value(b.profit ?? 0).cmp(a.profit ?? 0));
  return {
    currency,
    positions,
    total: total?.toString() ?? null,
    topThreePercent: percent(largest, total),
    ...returns(total, cost),
    ranked,
  };
}

type Group = ReturnType<typeof summarize>;
type Position = Group["positions"][number];

function describe(snapshot: LedgerAccountList) {
  const { currencies, warnings } = groupHoldings(snapshot);
  const sourceTimes = [
    ...new Set(snapshot.accounts.map((row) => row.sourceAsOf)),
  ];
  return {
    accountCount: snapshot.accounts.length,
    importedAt: snapshot.importedAt,
    source: snapshot.source ?? "ths",
    sourceTimes,
    warnings,
    groups: [...currencies].map(([currency, lots]) =>
      summarize(currency, lots, !warnings.length)
    ),
  };
}

function weight(value: Decimal | null, total: Decimal | null) {
  return value && total?.gt(0) ? value.times(100).div(total) : null;
}

function comparePosition(
  now: Position | undefined,
  before: Position | undefined,
  currentTotal: Decimal | null,
  previousTotal: Decimal | null
) {
  const current = now ? read(now.marketValue) : new Value(0);
  const previous = before ? read(before.marketValue) : new Value(0);
  const change = current && previous ? current.minus(previous) : null;
  const currentWeight = weight(current, currentTotal);
  const previousWeight = weight(previous, previousTotal);
  // Subtract before rounding. A position can change weight without changing value.
  const weightDelta =
    currentWeight && previousWeight
      ? currentWeight.minus(previousWeight)
      : null;
  const q0 = read(before?.quantity);
  const q1 = read(now?.quantity);
  // First change quantity at the old unit value. The residual captures the
  // change in unit value at the new quantity, including the interaction term.
  const quantityEffect =
    change && previous && q0?.gt(0) && q1?.gt(0)
      ? previous.times(q1.minus(q0)).div(q0).toDecimalPlaces(18)
      : null;
  return {
    now,
    before,
    delta: change?.toString() ?? null,
    currentWeight: currentWeight?.toFixed(2) ?? null,
    previousWeight: previousWeight?.toFixed(2) ?? null,
    weightDelta: weightDelta?.toString() ?? null,
    quantityEffect: quantityEffect?.toString() ?? null,
    unitValueEffect:
      change && quantityEffect ? change.minus(quantityEffect).toString() : null,
  };
}

function byCode(positions: Position[]) {
  return new Map(
    positions.map((item) => [JSON.stringify([item.fund, item.symbol]), item])
  );
}

function compareGroups(currency: string, now?: Group, before?: Group) {
  const a = byCode(now?.positions ?? []);
  const b = byCode(before?.positions ?? []);
  const current = now ? read(now.total) : new Value(0);
  const previous = before ? read(before.total) : new Value(0);
  const positions = [...new Set([...a.keys(), ...b.keys()])]
    .map((key) => comparePosition(a.get(key), b.get(key), current, previous))
    .filter(
      (item) =>
        item.delta !== "0" ||
        (item.weightDelta !== null && item.weightDelta !== "0") ||
        item.before?.quantity !== item.now?.quantity ||
        !item.now ||
        !item.before
    )
    .sort((left, right) =>
      new Value(right.delta ?? 0).abs().cmp(new Value(left.delta ?? 0).abs())
    );
  return {
    currency,
    current: current?.toString() ?? null,
    previous: previous?.toString() ?? null,
    delta: current && previous ? current.minus(previous).toString() : null,
    positions,
  };
}

function comparisonIssue(now: LedgerAccountList, previous?: LedgerAccountList) {
  if (!previous?.importedAt) {
    return "还没有上次快照。再导入一次同来源、同账户的持仓后即可比较。";
  }
  if (
    !(
      now.importedAt &&
      Date.parse(now.importedAt) > Date.parse(previous.importedAt)
    )
  ) {
    return "两次导入时间无法区分先后。";
  }
  if ((now.source ?? "ths") !== (previous.source ?? "ths")) {
    return "两次导入来源不同，不能直接比较。";
  }
  const ids = new Map(
    previous.accounts.map((account) => [account.externalId, account.sourceAsOf])
  );
  if (
    now.accounts.length !== ids.size ||
    now.accounts.some((account) => !ids.has(account.externalId))
  ) {
    return "两次导入的账户范围不同，请用相同范围的快照比较。";
  }
  if (
    now.source === "csv" &&
    now.accounts.some(({ externalId, sourceAsOf }) => {
      const date = ids.get(externalId);
      return sourceAsOf && date && sourceAsOf < date;
    })
  ) {
    return "本次 CSV 中有账户的数据日期早于上次，无法按导入顺序比较。";
  }
  return null;
}

export function analyzePortfolio(
  current: LedgerAccountList,
  previous?: LedgerAccountList
) {
  const report = describe(current);
  const prior = previous && describe(previous);
  const issue =
    comparisonIssue(current, previous) ??
    (report.warnings.length || prior?.warnings.length
      ? "有快照明细不完整，无法核对两次持仓变化。"
      : null);
  const now = new Map(report.groups.map((group) => [group.currency, group]));
  const before = new Map(prior?.groups.map((group) => [group.currency, group]));
  const currencies = new Set([...now.keys(), ...before.keys()]);
  return {
    ...report,
    comparisonIssue: issue,
    previousImportedAt: prior?.importedAt ?? null,
    previousSourceTimes: prior?.sourceTimes ?? [],
    changes: issue
      ? []
      : [...currencies].map((currency) =>
          compareGroups(currency, now.get(currency), before.get(currency))
        ),
  };
}

export type PortfolioReport = ReturnType<typeof analyzePortfolio>;

export interface PortfolioAdjustment {
  direction?: "up" | "down" | undefined;
  targetPercent: string;
}

export interface PortfolioTarget extends PortfolioAdjustment {
  currency?: string | undefined;
  instrument: string;
  selected?: number | undefined;
}

function matchesTarget(row: Position, index: number, request: PortfolioTarget) {
  if (request.selected !== undefined) {
    // A chart rank is absolute within this currency. Require the actual
    // symbol too, so a redacted or truncated label cannot select a position.
    return index + 1 === request.selected && row.symbol === request.instrument;
  }
  const code = request.instrument.trim().toUpperCase();
  return row.symbol === code || row.name?.trim().toUpperCase() === code;
}

function adjustedLeaders(
  group: Group,
  item: Position,
  total: Decimal,
  current: Decimal,
  next: Decimal
) {
  // Other holdings keep their order. Compare the top three and the selected
  // row over a common denominator, without rounding the funding ratio.
  const raising = next.gt(current);
  const divisor = raising ? total.minus(current) : new Exact(1);
  const factor = raising ? total.minus(next) : new Exact(1);
  const values = group.positions
    .filter((row) => row !== item)
    .slice(0, 3)
    .map((row) => factor.times(row.marketValue ?? 0));
  values.push(next.times(divisor));
  values.sort((a, b) => b.cmp(a));
  const leaders = Exact.sum(...values.slice(0, 3));
  return leaders.times(100).div(total.times(divisor)).toFixed(2);
}

function directionError(
  direction: PortfolioAdjustment["direction"],
  delta: Decimal
): string | undefined {
  if (direction === "up" && !delta.gt(0)) {
    return "按未舍入的市值核对，目标比例不高于当前仓位，无法上调。请核对目标或改用「调到」。";
  }
  if (direction === "down" && !delta.lt(0)) {
    return "按未舍入的市值核对，目标比例不低于当前仓位，无法下调。请核对目标或改用「调到」。";
  }
  return undefined;
}

/** Fix the same-currency denominator. Sales stay in cash, increases are funded
 * by reducing all other positions in proportion to their current market value. */
export function simulatePortfolio(
  report: PortfolioReport,
  request: PortfolioTarget
) {
  const currency = request.currency?.trim().toUpperCase();
  const candidates = report.groups.flatMap((bucket) =>
    bucket.positions
      .filter(
        (row, index) =>
          (!currency || currency === bucket.currency) &&
          matchesTarget(row, index, request)
      )
      .map((row) => ({ group: bucket, item: row }))
  );
  const base = {
    source: report.source,
    importedAt: report.importedAt,
    sourceTimes: report.sourceTimes,
  };
  const [match] = candidates;
  if (!(match && report.importedAt && request.instrument.trim())) {
    return { ...base, error: "未匹配持仓，请核对导入记录、证券代码和币种。" };
  }
  if (candidates.length !== 1) {
    return { ...base, error: "匹配到多项持仓，请指定唯一的证券代码和币种。" };
  }
  if (!allocationTargetSchema.safeParse(request.targetPercent).success) {
    return {
      ...base,
      error:
        "目标比例应在 0% 到 100% 之间，最多保留四位小数，请去掉多余的前导零。",
    };
  }
  const { group, item } = match;
  if (!thsCurrencyCode(group.currency)) {
    return { ...base, error: "无法核实持仓币种，请核对币种后再试算。" };
  }
  const basis = marketAmount(group.total);
  const current = marketAmount(item.marketValue);
  if (!(basis?.gt(0) && current?.gte(0) && current.lte(basis))) {
    return { ...base, error: "可用市值不完整或合计为零，暂时无法试算。" };
  }
  const total = new Exact(basis);
  const next = total.times(request.targetPercent).div(100);
  const delta = next.minus(current);
  const error = directionError(request.direction, delta);
  if (error) {
    return { ...base, error };
  }
  if (next.toString().length > 120 || delta.toString().length > 120) {
    return { ...base, error: "市值精度超出可展示范围，无法准确试算。" };
  }
  return {
    ...base,
    error: null,
    currency: group.currency,
    total: group.total,
    item,
    targetPercent: request.targetPercent,
    targetValue: next.toString(),
    delta: delta.toString(),
    cash: delta.lt(0) ? delta.neg().toString() : "0",
    topThreeBefore: group.topThreePercent,
    topThreeAfter: adjustedLeaders(group, item, total, current, next),
  };
}

export type PortfolioScenario = ReturnType<typeof simulatePortfolio>;
