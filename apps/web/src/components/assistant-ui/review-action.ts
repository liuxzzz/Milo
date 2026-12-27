import type { ConversationTurn } from "@milo/contracts";

export interface ReviewAction<Choice> {
  ask: (choice: Choice) => void;
  messageId: string;
}

export type ReviewRequest = Pick<ConversationTurn, "question" | "answer"> & {
  historyMonth: string;
  local: true;
};

interface Target<Choice> {
  after: string;
  messageId: string;
  request: (choice: Choice) => ReviewRequest | null;
}

// The selected chat month owns the scope even when the figure shows a
// different month. Only the last answer can still supply a review context.
export function reviewTarget<Choice>(
  latest: ConversationTurn,
  month: string | null,
  blocked: boolean,
  view: "calendar" | "curve" | "timeline" | "positions" | "comparison",
  format: (choice: Choice) => string | null
): Target<Choice> | null {
  if (
    blocked ||
    !month ||
    !latest.local ||
    latest.holdingsOnly ||
    latest.allocation ||
    !latest.answer ||
    latest.historyMonth !== month ||
    latest.review?.kind !== "ths" ||
    latest.review.month !== month ||
    (view === "timeline" ? !latest.timeline : latest.review.view !== view)
  ) {
    return null;
  }
  return {
    messageId: `${latest.id}-answer`,
    after: latest.id,
    request(choice) {
      const question = format(choice);
      return question
        ? { local: true, historyMonth: month, question, answer: null }
        : null;
    },
  };
}

export function bindReviewAction<Choice>(
  target: Target<Choice> | null,
  submit: (request: ReviewRequest, after: string) => void
): ReviewAction<Choice> | undefined {
  if (target) {
    return {
      messageId: target.messageId,
      ask(choice) {
        const request = target.request(choice);
        if (request) {
          submit(request, target.after);
        }
      },
    };
  }
}
