import {
  type ConversationTurn,
  type InvestigationScope,
  investigationActions,
} from "@milo/contracts";
import { recentInvestigation } from "../../lib/investigation-context";
import {
  bindReviewAction,
  type ReviewAction,
  type ReviewRequest,
  reviewTarget,
} from "./review-action";

export interface InvestigationAction extends ReviewAction<string> {
  scope?: InvestigationScope;
}

export function bindInvestigation(
  turns: ConversationTurn[],
  month: string | null,
  blocked: boolean,
  submit: (request: ReviewRequest, after: string) => void
): InvestigationAction | undefined {
  const latest = turns.at(-1);
  if (!latest || blocked || !month) {
    return;
  }
  const scope = recentInvestigation(turns, month);
  if (!scope) {
    return;
  }
  if (latest.review?.kind !== "investigation") {
    return {
      messageId: `${latest.id}-answer`,
      ask(value) {
        if (value === "返回综合复盘") {
          submit(
            { local: true, historyMonth: month, question: value, answer: null },
            latest.id
          );
        }
      },
    };
  }
  const allowed = new Set(investigationActions(scope).map((a) => a.question));
  if (scope.offset > 0) {
    allowed.add("上一页");
  }
  if (scope.offset + scope.page.length < scope.count) {
    allowed.add("下一页");
  }
  const target = reviewTarget<string>(
    latest,
    month,
    blocked,
    "investigation",
    (v) => (allowed.has(v) ? v : null)
  );
  const action = bindReviewAction(target, submit);
  if (action) {
    return { ...action, scope };
  }
}
