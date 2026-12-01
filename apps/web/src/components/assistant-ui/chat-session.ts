import {
  type ChatFiling,
  type ChatRequest,
  chatBodyLimit,
  chatFilingSchema,
  chatRequestIdSchema,
  chatResponseSchema,
} from "@milo/contracts";
import { sameFiling } from "./chat-filing";

export const chatTurnKey = "milo.chat.turns.v1";
export const chatDraftKey = "milo.chat.draft.v1";
export const maxQuestionLength = 4000;
const maxStoredCharacters = 192_000;
const maxStoredTurns = 48;

export interface ChatTurn {
  announcement?: boolean | undefined;
  answer: string | null;
  confirmingDraftId?: string | undefined;
  draftId?: string | undefined;
  filing?: ChatFiling | undefined;
  id: string;
  question: string;
}

function isTurn(value: unknown): value is ChatTurn {
  if (!value || typeof value !== "object") {
    return false;
  }
  return (
    "id" in value &&
    chatRequestIdSchema.safeParse(value.id).success &&
    "question" in value &&
    typeof value.question === "string" &&
    (!("filing" in value) ||
      chatFilingSchema.safeParse(value.filing).success) &&
    (!("draftId" in value) ||
      chatRequestIdSchema.safeParse(value.draftId).success) &&
    (!("confirmingDraftId" in value) ||
      chatRequestIdSchema.safeParse(value.confirmingDraftId).success) &&
    ("announcement" in value && value.announcement === true
      ? value.question === "" &&
        "filing" in value &&
        "answer" in value &&
        typeof value.answer === "string"
      : value.question.trim().length > 0) &&
    value.question.length <= maxQuestionLength &&
    "answer" in value &&
    (value.answer === null ||
      chatResponseSchema.safeParse({ text: value.answer }).success)
  );
}

export function readChatSession() {
  try {
    const serialized = sessionStorage.getItem(chatTurnKey);
    if (serialized && serialized.length <= maxStoredCharacters) {
      const values: unknown = JSON.parse(serialized);
      if (
        Array.isArray(values) &&
        values.length <= maxStoredTurns &&
        values.every(isTurn) &&
        new Set(values.map((turn) => turn.id)).size === values.length
      ) {
        return values;
      }
    }
  } catch {
    // A tab with storage disabled can still hold a conversation in memory.
  }
  return [];
}

export function retainTurns(turns: ChatTurn[]) {
  const recent = turns.slice(-maxStoredTurns);
  while (
    recent.length > 1 &&
    JSON.stringify(recent).length > maxStoredCharacters
  ) {
    recent.shift();
  }
  return recent;
}

export function writeChatSession(turns: ChatTurn[]) {
  try {
    sessionStorage.setItem(chatTurnKey, JSON.stringify(turns));
  } catch {
    // Memory is authoritative when browser storage is unavailable.
  }
}

export function readDraft() {
  try {
    return (sessionStorage.getItem(chatDraftKey) ?? "").slice(
      0,
      maxQuestionLength
    );
  } catch {
    return "";
  }
}

export function writeDraft(draft: string) {
  try {
    if (draft) {
      sessionStorage.setItem(chatDraftKey, draft);
    } else {
      sessionStorage.removeItem(chatDraftKey);
    }
  } catch {
    // The composer still holds unsent text in this tab.
  }
}

// Retain complete, most recent exchanges under both the message and UTF-8 transport limits.
export function chatPayload(turns: ChatTurn[]) {
  const last = turns.at(-1);
  if (!last) {
    throw new Error("请先输入问题。");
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
