import {
  type ChatRequest,
  type ConversationTurn as ChatTurn,
  chatBodyLimit,
} from "@milo/contracts";
import { sameFiling } from "./chat-filing";

const maxQuestionLength = 4000;
// Retain complete, most recent exchanges under both the message and UTF-8 transport limits.
export function chatPayload(historyTurns: ChatTurn[]) {
  const last = historyTurns.at(-1);
  if (!last) {
    throw new Error("请先输入问题。");
  }
  const turns = historyTurns.filter((turn) => turn.local === last.local);
  if (last.local) {
    const previous = turns
      .slice(0, -1)
      .reverse()
      .find((turn) => turn.answer);
    return {
      body: JSON.stringify({
        local: true,
        review: previous?.review,
        messages: [{ role: "user", content: last.question }],
      }),
      shortened: false,
    };
  }
  const { filing, confirmingDraftId: draftId } = last;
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
