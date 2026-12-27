import type { ConversationTurn, ReviewTimeline } from "@milo/contracts";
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
  const { offset, count, selected, items } = timeline;
  const end = offset + items.length;
  return {
    direction: timeline.kind === "cycle" ? "从早到晚" : "从新到旧",
    range: `第 ${offset + 1}–${end} 笔，共 ${count} 笔`,
    back: !selected && offset > 0,
    more: !selected && end < count,
  };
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
  if (timeline.selected) {
    options.delete(timeline.selected);
    options.add("返回时间线");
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
  const { before, after, phase, basis, realized, side } = item;
  const cost = realized === undefined ? "含费买入成本" : "分摊成本";
  return {
    side: side ? sides[side] : undefined,
    dateKind: item.book === "fund" ? "确认日" : "入账日",
    phase,
    balance:
      before !== undefined && after !== undefined
        ? `${before} → ${after}`
        : undefined,
    cost: basis === undefined ? undefined : `${cost} ${basis}`,
    realized: realized === undefined ? undefined : `已实现盈亏 ${realized}`,
  };
}
