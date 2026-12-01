import { type ConversationTurn, conversationTurnSchema } from "@milo/contracts";

export const chatTurnKey = "milo.chat.turns.v1";
export const chatDraftKey = "milo.chat.draft.v1";
export const maxQuestionLength = 4000;
const maxStoredCharacters = 192_000;
const maxStoredTurns = 48;

export function readChatSession(): ConversationTurn[] {
  try {
    const serialized = sessionStorage.getItem(chatTurnKey);
    if (serialized && serialized.length <= maxStoredCharacters) {
      const values: unknown = JSON.parse(serialized);
      if (
        Array.isArray(values) &&
        values.length <= maxStoredTurns &&
        values.every(
          (value) => conversationTurnSchema.safeParse(value).success
        ) &&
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

export function readDraft(id?: string) {
  try {
    return (
      sessionStorage.getItem(id ? `${chatDraftKey}.${id}` : chatDraftKey) ?? ""
    ).slice(0, maxQuestionLength);
  } catch {
    return "";
  }
}

export function writeDraft(draft: string, id?: string) {
  try {
    if (draft) {
      sessionStorage.setItem(
        id ? `${chatDraftKey}.${id}` : chatDraftKey,
        draft
      );
    } else {
      sessionStorage.removeItem(id ? `${chatDraftKey}.${id}` : chatDraftKey);
    }
  } catch {
    // The composer still holds unsent text in this tab.
  }
}
