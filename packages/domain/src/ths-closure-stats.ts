import type { ThsHistoryAccount } from "@milo/contracts";
import type { Decimal } from "decimal.js";
import { z } from "zod";
import {
  replayThsCycle,
  thsCurrencyCode,
  traceThsQuantity,
} from "./ths-cycle.js";

interface Group {
  closing: NonNullable<ThsHistoryAccount["cleared"]>[number];
  currency: string | null;
  rows: ThsHistoryAccount["transactions"];
}
interface Item {
  buys: number;
  closeDate: string;
  cycleNumber: number;
  days: number;
  fee: Decimal | null;
  first: number;
  group: number;
  last: number;
  openDate: string;
  profit: Decimal | null;
  reason?: string;
  sells: number;
}
type Priced = Item & { profit: Decimal; fee: Decimal };
const date = z.iso.date();
const dayMs = 86_400_000;

function checkGroups(groups: Group[]): string | undefined {
  const names = new Set<string>();
  const currencies = new Set(groups.map((g) => g.currency).filter(Boolean));
  const symbol = groups[0]?.closing.symbol;
  let nextOpen: string | undefined;
  for (const { closing, rows } of groups) {
    const { cycleCount, openDate, closeDate } = closing;
    if (!(symbol?.trim() && closing.symbol === symbol)) {
      return "清仓记录的证券代码缺失或不一致，无法确认同一证券。";
    }
    if (!(cycleCount && Number.isSafeInteger(cycleCount) && cycleCount > 0)) {
      return "清仓次数缺失或无效，请重新同步清仓月。";
    }
    if (nextOpen && closeDate >= nextOpen) {
      return "同一证券的清仓记录存在重叠，无法将流水唯一分配给各段持仓。";
    }
    nextOpen = openDate;
    if (closing.name) {
      names.add(closing.name);
    }
    for (const row of rows) {
      if (row.name) {
        names.add(row.name);
      }
    }
  }
  if (names.size > 1) {
    return "同一代码对应不同证券名称，无法确认是同一证券。";
  }
  if (currencies.size > 1) {
    return "清仓记录的账户币种不一致，无法合并比较。";
  }
}

function readGroup(
  { closing, rows, currency, group }: Group & { group: number },
  cutoff: string,
  remaining: number
) {
  // Only the original group has provider totals. Reconcile it in full even
  // when the requested cutoff or limit falls between two of its cycles.
  const replay = replayThsCycle(rows, closing, currency);
  const trace = replay.ok ? replay : traceThsQuantity(rows, closing);
  if (!trace.ok) {
    return trace.reason;
  }
  const items: Item[] = [];
  for (
    let i = trace.cycles.length - 1;
    i >= 0 && items.length < remaining;
    i -= 1
  ) {
    const cycle = trace.cycles[i];
    const openDate = cycle && rows[cycle.first - 1]?.date;
    const closeDate = cycle && rows[cycle.last - 1]?.date;
    if (!(openDate && closeDate)) {
      return "清仓分段与原始交易流水不对应。";
    }
    if (closeDate > cutoff) {
      continue;
    }
    const { first, last } = cycle;
    const buys = trace.effects
      .slice(first - 1, last)
      .filter((e) => e.side === "买入").length;
    const cash = replay.ok ? replay.cycles[i] : undefined;
    items.push({
      group,
      cycleNumber: i + 1,
      first,
      last,
      openDate,
      closeDate,
      days: (Date.parse(closeDate) - Date.parse(openDate)) / dayMs,
      buys,
      sells: last - first + 1 - buys,
      fee: cash?.fees ?? null,
      profit: cash?.profit ?? null,
      ...(!replay.ok && { reason: replay.reason }),
    });
  }
  return items;
}

function summarize(items: Item[]) {
  if (
    !items.every(
      (item): item is Priced => item.profit !== null && item.fee !== null
    )
  ) {
    return null;
  }
  const [latest, previous] = items;
  if (!(latest && previous)) {
    return null;
  }
  // Start with replay's high-precision decimals. Classify signs and sum
  // before formatting so sub-cent gains and losses never become flat.
  let { profit, fee: fees } = latest;
  for (const item of items.slice(1)) {
    profit = profit.plus(item.profit);
    fees = fees.plus(item.fee);
  }
  return {
    profit,
    fees,
    profitChange: latest.profit.minus(previous.profit),
    feeChange: latest.fee.minus(previous.fee),
    wins: items.filter((i) => i.profit.gt(0)).length,
    losses: items.filter((i) => i.profit.lt(0)).length,
    flat: items.filter((i) => i.profit.isZero()).length,
  };
}

/** Call with complete closing groups from one verified account and market.
 * Group indices refer to the caller's array. Cycle and T numbers start at 1. */
export function compareThsClosures(
  groups: Group[],
  limit: number,
  cutoff: string
) {
  if (!Number.isSafeInteger(limit) || limit < 2 || limit > 6) {
    return "请选择最近 2 到 6 次清仓进行比较。";
  }
  if (!date.safeParse(cutoff).success) {
    return "请指定有效的清仓截止日期。";
  }
  const ranked = groups
    .map((source, group) => ({
      ...source,
      group,
      currency: thsCurrencyCode(source.currency),
    }))
    .sort((a, b) => b.closing.closeDate.localeCompare(a.closing.closeDate));
  const issue = checkGroups(ranked);
  if (issue) {
    return issue;
  }
  let currency: string | null = null;
  const items: Item[] = [];
  for (const group of ranked) {
    const selected = readGroup(group, cutoff, limit - items.length);
    if (typeof selected === "string") {
      return selected;
    }
    if (selected.length) {
      currency ??= group.currency;
      items.push(...selected);
    }
  }
  return { currency, items, stats: summarize(items) };
}
