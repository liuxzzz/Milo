import {
  backToInvestigation,
  type ChatRequest,
  type ConversationTurn as ChatTurn,
  chatBodyLimit,
} from "@milo/contracts";
import {
  isAllocationScenarioRequest,
  isHoldScenarioRequest,
} from "@milo/domain";
import { sameFiling } from "./chat-filing";
import { recentInvestigation } from "./investigation-context";

const maxQuestionLength = 4000;
// Inbox actions explicitly request all accounts and an exact day or interval.
// Never reuse a narrower security filter or a superseded month revision.
const freshPeriod =
  /^全部账户，\d{4}-\d{2}-\d{2}(?:到\d{4}-\d{2}-\d{2})?的(?:交易频率|原则偏差|收益归因)$/u;
function priorReview(last: ChatTurn, turns: ChatTurn[], previous?: ChatTurn) {
  // Never borrow an H number from an earlier visit to the allocation view.
  if (last.allocation && isAllocationScenarioRequest(last.question)) {
    return previous?.allocation && previous.answer
      ? previous.review
      : undefined;
  }
  if (last.historyMonth && isHoldScenarioRequest(last.question)) {
    return previous?.historyMonth === last.historyMonth && previous.answer
      ? previous.review
      : undefined;
  }
  if (last.historyMonth && freshPeriod.test(last.question)) {
    return;
  }
  const latest = turns
    .slice(0, -1)
    .reverse()
    .find((turn) => turn.answer);
  if (latest?.review?.kind === "investigation" && latest.id !== previous?.id) {
    return;
  }
  if (
    latest?.review?.kind === "ths" &&
    latest.review.hold &&
    latest.id !== previous?.id
  ) {
    return;
  }
  return latest?.review;
}

function localReviewContext(
  last: ChatTurn,
  turns: ChatTurn[],
  historyTurns: ChatTurn[]
) {
  return last.historyMonth && backToInvestigation.test(last.question.trim())
    ? recentInvestigation(historyTurns.slice(0, -1), last.historyMonth)
    : priorReview(last, turns, historyTurns.at(-2));
}
// Retain complete, most recent exchanges under both the message and UTF-8 transport limits.
export function chatPayload(historyTurns: ChatTurn[]) {
  const last = historyTurns.at(-1);
  if (!last) {
    throw new Error("请先输入问题。");
  }
  if (
    last.allocation &&
    (!last.local || last.historyMonth || last.holdingsOnly)
  ) {
    throw new Error("请在本机持仓分布模式中提问。");
  }
  // Both CSV review and allocation run locally without a selected month.
  // They must never inherit one another's review scope.
  const turns = historyTurns.filter(
    (turn) =>
      turn.local === last.local &&
      turn.allocation === last.allocation &&
      turn.historyMonth === last.historyMonth &&
      turn.holdingsOnly === last.holdingsOnly
  );
  if (last.local) {
    const prior = localReviewContext(last, turns, historyTurns);
    return {
      body: JSON.stringify({
        local: true,
        allocation: last.allocation,
        historyMonth: last.historyMonth,
        review: prior,
        messages: [{ role: "user", content: last.question }],
      }),
      shortened: false,
    };
  }
  const filing = last.holdingsOnly ? undefined : last.filing;
  const draftId = last.holdingsOnly ? undefined : last.confirmingDraftId;
  const marker = filing
    ? turns
        .map((t) => t.announcement && sameFiling(t.filing, filing))
        .lastIndexOf(true)
    : -1;
  const sinceFiling =
    marker < 0
      ? undefined
      : turns.slice(marker + 1, -1).filter((t) => t.answer && !t.announcement)
          .length;
  // Only count completed user turns included in this request, including after transcript trimming.
  const encode = (history: ChatRequest["messages"]) =>
    JSON.stringify({
      holdingsOnly: last.holdingsOnly,
      filing,
      draftId,
      messages: history,
      turnsSinceFiling:
        sinceFiling === undefined
          ? undefined
          : Math.min(sinceFiling, (history.length - 1) / 2),
    });
  let messages: ChatRequest["messages"] = [
    { role: "user", content: last.question },
  ];
  let shortened = false;
  for (let index = turns.length - 2; index >= 0; index -= 1) {
    const turn = turns[index];
    if (!turn?.answer || turn.announcement) {
      continue;
    }
    if (messages.length + 2 > 24) {
      shortened = true;
      break;
    }
    const answer =
      turn.answer.length > maxQuestionLength
        ? `${turn.answer.slice(0, 2800)}\n（此前回答有节选）\n${turn.answer.slice(-1100)}`
        : turn.answer;
    const candidate: ChatRequest["messages"] = [
      { role: "user", content: turn.question },
      { role: "assistant", content: answer },
      ...messages,
    ];
    if (new TextEncoder().encode(encode(candidate)).length > chatBodyLimit) {
      shortened = true;
      break;
    }
    shortened ||= answer !== turn.answer;
    messages = candidate;
  }
  return { body: encode(messages), shortened };
}
