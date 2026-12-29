import type { HabitAnalysis, HabitTrade } from "./ths-habits.js";

type Side = HabitTrade["side"];
interface Direction {
  ambiguous: number;
  buyToSell: number;
  intervals: number[];
  same: number;
  sellToBuy: number;
}

function median(sorted: number[]) {
  const high = Math.floor(sorted.length / 2);
  const a = sorted[high];
  const b = sorted[sorted.length % 2 ? high : high - 1];
  return a === undefined || b === undefined ? null : (a + b) / 2;
}

// Compare adjacent dates of one identified security within one account.
// A date with both directions interrupts the sequence. It is never treated
// as either a settlement order or evidence of a complete holding period.
function directions(trades: HabitTrade[], result: Direction) {
  const days = new Map<string, Side | "both">();
  for (const trade of trades) {
    const { date } = trade.row;
    const prior = days.get(date);
    days.set(date, !prior || prior === trade.side ? trade.side : "both");
  }
  let previous: { date: string; side: Side | "both" } | undefined;
  // The parent analysis stores newest dates first. Walk oldest first.
  for (const [date, side] of [...days].reverse()) {
    if (previous) {
      if (previous.side === "both" || side === "both") {
        result.ambiguous += 1;
      } else if (previous.side === side) {
        result.same += 1;
      } else {
        if (side === "sell") {
          result.buyToSell += 1;
        } else {
          result.sellToBuy += 1;
        }
        result.intervals.push(
          (Date.parse(date) - Date.parse(previous.date)) / 86_400_000
        );
      }
    }
    previous = { date, side };
  }
}

const noNote = /^(?:[-—–]+|无|暂无|未提供|未知|n\/a|null|unknown)?$/iu;

export function describeTradingStyle(analysis: HabitAnalysis) {
  const { days, trades, repeated, style, deviations } = analysis;
  const direction: Direction = {
    buyToSell: 0,
    sellToBuy: 0,
    same: 0,
    ambiguous: 0,
    intervals: [],
  };
  let repeatedTrades = 0;
  for (const group of repeated) {
    repeatedTrades += group.trades.length;
    if (group.trades[0]?.kind === "stock") {
      directions(group.trades, direction);
    }
  }
  const intervals = direction.intervals.sort((a, b) => a - b);
  const changed = direction.buyToSell + direction.sellToBuy;
  const busy = style.reduce(
    (max, month) => Math.max(max, month.trades.length),
    0
  );
  const busiest = style.filter((m) => m.trades.length === busy);
  const noted = trades.filter(
    (t) => !noNote.test(t.row.note?.trim() ?? "")
  ).length;
  const repeatedActivity = trades.length
    ? repeatedTrades / trades.length
    : null;
  const buys = trades.filter((t) => t.side === "buy").length;
  const stocks = trades.filter((t) => t.kind === "stock").length;
  return {
    activeMonths: style.length,
    busiest: busiest.map((m) => m.key),
    maxMonthly: busy,
    medianDaily: median(days.map((g) => g.trades.length)),
    buys,
    sells: trades.length - buys,
    stocks,
    funds: trades.length - stocks,
    repeatedTrades,
    repeatedActivity,
    notes: noted,
    unclassified: trades.length - analysis.identified.size,
    bothDays: new Set(analysis.both.map((g) => g.key)).size,
    affected: new Set(deviations.flatMap((g) => g.trades)).size,
    switches: {
      buysAfterSells: direction.sellToBuy,
      sellsAfterBuys: direction.buyToSell,
      compared: changed + direction.same,
      changed,
      ambiguous: direction.ambiguous,
      medianDays: median(intervals),
    },
  };
}
