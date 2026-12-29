import { isPeriodicRequest, isPersonalMemoryRequest } from "@milo/domain";
import { parseMemoryEdit } from "./personal-memory";

const chatDraftKey = "milo.chat.draft.v1";
export const maxQuestionLength = 4000;

// Commands open local confirmation forms. Do not retain their contents in a
// draft that can later be restored in a cloud conversation.
export function localPanelFor(text: string) {
  const question = text.trim();
  if (isPeriodicRequest(question)) {
    return "periodic";
  }
  if (isPersonalMemoryRequest(question) || parseMemoryEdit(question)) {
    return "memory";
  }
  return null;
}

export function readDraft(id: string) {
  try {
    return (sessionStorage.getItem(`${chatDraftKey}.${id}`) ?? "").slice(
      0,
      maxQuestionLength
    );
  } catch {
    return "";
  }
}

export function writeDraft(draft: string, id: string) {
  const key = `${chatDraftKey}.${id}`;
  try {
    if (draft && !localPanelFor(draft)) {
      sessionStorage.setItem(key, draft);
    } else {
      sessionStorage.removeItem(key);
    }
  } catch {
    // The composer still holds unsent text in this tab.
  }
}
