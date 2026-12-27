import type { ConversationTurn, ReviewHabits } from "@milo/contracts";
import { habitRule } from "@milo/domain";
import { sameScope, validMonth } from "./history-ui";
import {
  type ReviewAction,
  type ReviewRequest,
  reviewTarget,
} from "./review-action";

export type HabitsAction = ReviewAction<string>;
export const habitViews = {
  days: "交易频率",
  repeated: "反复交易",
  both: "同日双向",
  deviations: "原则偏差",
} as const;

export function startHabits(
  month: string,
  latest: ConversationTurn | undefined
): ReviewRequest | null {
  if (
    !validMonth(month) ||
    (latest?.answer === null && sameScope(latest, month))
  ) {
    return null;
  }
  return {
    local: true,
    historyMonth: month,
    question: "操作习惯",
    answer: null,
  };
}

export function habitPage(report: ReviewHabits) {
  const { evidence, groups } = report;
  const { offset, count } = evidence ?? report;
  const end = offset + (evidence?.rows.length ?? groups.length);
  const unit = evidence ? "笔" : "组";
  const numbers = end === offset + 1 ? String(end) : `${offset + 1}–${end}`;
  return {
    back: offset > 0,
    more: end < count,
    range: count ? `第 ${numbers} ${unit}，共 ${count} ${unit}` : null,
  };
}

export function habitsTarget(
  latest: ConversationTurn | undefined,
  month: string | null,
  blocked: boolean
) {
  if (!latest?.habits) {
    return null;
  }
  const { groups, evidence, view } = latest.habits;
  const { back, more } = habitPage(latest.habits);
  const allowed = new Set<string>(Object.values(habitViews));
  allowed.delete(habitViews[view]);
  for (const { number } of groups) {
    if (number !== evidence?.group) {
      allowed.add(`G${number}`);
    }
  }
  if (evidence) {
    allowed.add("返回操作习惯");
    for (const { number } of evidence.rows) {
      if (number !== evidence.selected) {
        allowed.add(`E${number}`);
      }
    }
  }
  if (back) {
    allowed.add("上一页");
  }
  if (more) {
    allowed.add("下一页");
  }
  return reviewTarget<string>(latest, month, blocked, "habits", (value) =>
    allowed.has(value) ? value : null
  );
}

export function habitRuleHint(value: string) {
  const rule = habitRule(value.trim());
  if (!rule) {
    return null;
  }
  if (rule.kind === "both") {
    return "在「操作习惯」核对同一账户、同一代码在同一天是否既买又卖。";
  }
  const period = rule.kind === "day" ? "每日" : "每月";
  return `在「操作习惯」核对全部账户${period}合计是否超过 ${rule.limit} 笔。只看单个账户时不核对这条上限。`;
}
