import type { ConversationTurn, ReviewTimeline } from "@milo/contracts";
import { thsTradeSide } from "@milo/domain";
import { type ReviewAction, reviewTarget } from "./review-action";

export type TimelineAction = ReviewAction<string>;
export type TimelineItem = ReviewTimeline["items"][number];
const sides = { earlier: "前期", later: "后期", period: "区间" };
export const timelineTitles = {
  month: "月度交易时间线",
  window: "区间交易时间线",
  cycle: "清仓交易时间线",
};

export function timelinePage(timeline: ReviewTimeline) {
  const { offset, count, selected, items, cycleCount } = timeline;
  const end = offset + items.length;
  const cycles = cycleCount ? ` · 共 ${cycleCount} 次清仓` : "";
  return {
    direction: timeline.kind === "cycle" ? "从早到晚" : "从新到旧",
    range: `第 ${offset + 1}–${end} 笔，共 ${count} 笔${cycles}`,
    back: !selected && offset > 0,
    more: !selected && end < count,
  };
}

// A six-row page can span several cycles. Jump to the adjacent cycle
// outside this page, without changing the global T references.
export function timelineJumps(timeline: ReviewTimeline) {
  const { kind, cycleCount, items, selected } = timeline;
  const first = items[0]?.cycleNumber;
  const last = items.at(-1)?.cycleNumber;
  if (kind !== "cycle" || selected || !(cycleCount && first && last)) {
    return [];
  }
  return [first - 1, last + 1]
    .filter((n) => n > 0 && n <= cycleCount)
    .map((n) => `第${n}次清仓`);
}

// Ask with the selected ledger reference only. The agent re-reads the
// original entry and checks the evidence before attributing any profit.
export function timelineSaleQuestion({
  kind,
  selected,
  items,
}: ReviewTimeline) {
  if (!selected || kind === "cycle") {
    return;
  }
  const row = items.find((item) => item.ref === selected);
  if (row?.book === "stock" && thsTradeSide(row.operation) === "卖出") {
    return `${selected} 这笔卖出赚了多少`;
  }
}

export function timelineTarget(
  latest: ConversationTurn | undefined,
  month: string | null,
  blocked: boolean
) {
  if (!latest?.timeline) {
    return null;
  }
  const { timeline } = latest;
  const { back, more } = timelinePage(timeline);
  const options = new Set(timeline.items.map(({ ref }) => ref));
  for (const question of timelineJumps(timeline)) {
    options.add(question);
  }
  if (timeline.selected) {
    options.delete(timeline.selected);
    options.add("返回时间线");
    const sale = timelineSaleQuestion(timeline);
    if (sale) {
      options.add(sale);
    }
  }
  if (back) {
    options.add("上一页");
  }
  if (more) {
    options.add("下一页");
  }
  return reviewTarget<string>(latest, month, blocked, "timeline", (value) =>
    options.has(value) ? value : null
  );
}

export function timelineDetails(item: TimelineItem) {
  const { before, after, phase, basis, realized, side, cycleNumber } = item;
  const cost = realized === undefined ? "含费买入成本" : "分摊成本";
  return {
    side: side ? sides[side] : undefined,
    dateKind: item.book === "fund" ? "确认日" : "入账日",
    phase: phase && cycleNumber ? `第 ${cycleNumber} 次 · ${phase}` : phase,
    balance:
      before !== undefined && after !== undefined
        ? `${before} → ${after}`
        : undefined,
    cost: basis === undefined ? undefined : `${cost} ${basis}`,
    realized: realized === undefined ? undefined : `已实现盈亏 ${realized}`,
  };
}
