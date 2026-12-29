import type { ConversationTurn } from "@milo/contracts";

// Match the same bounded, uninterrupted slice used by the server. Explicit
// returns can reopen a report after drilling into a native chart or timeline.
export function recentInvestigation(prior: ConversationTurn[], month: string) {
  for (const turn of prior.slice(-48).reverse()) {
    if (
      !turn.local ||
      turn.historyMonth !== month ||
      !turn.answer ||
      !turn.review
    ) {
      return;
    }
    if (turn.review.kind === "investigation") {
      return turn.review;
    }
  }
}
