import type { AgentRuntime, createDeepSeekChat } from "@milo/agent";
import type { ChatRequest, ChatResponse } from "@milo/contracts";
import {
  isAllocationScenarioRequest,
  isPeriodicRequest,
  isPersonalMemoryRequest,
  isTradeHabitRequest,
} from "@milo/domain";
import { replyToMandateCommand } from "./chat-mandate-reply.js";
import { modelHistory, reviewEntryHint } from "./chat-privacy.js";
import {
  handleResearchNote,
  requestsResearchEdit,
} from "./chat-research-note.js";
import { createChatTools } from "./chat-tools.js";

export const memoryHint =
  "请点「本机复盘」里的「个人记忆」，在本机查看或管理投资原则、偏好和投资期限。";
export const habitHint =
  "请点「本机复盘」，选择已同步的月份，再问「交易风格」「操作习惯」或「原则偏差」。";

interface ResearchOptions {
  conversation: Pick<
    ReturnType<typeof createDeepSeekChat>,
    "reply" | "extractResearchNote"
  >;
  database: Parameters<typeof createChatTools>[0];
  reportTools?: ((names: string[]) => void) | undefined;
  requestId?: string | undefined;
  review: AgentRuntime["review"];
  secConfigured: boolean;
}

export async function replyToResearch(
  request: ChatRequest,
  signal: AbortSignal,
  options: ResearchOptions
): Promise<ChatResponse> {
  signal.throwIfAborted();
  const last = request.messages.at(-1);
  if (last?.role !== "user" || request.local || request.holdingsOnly) {
    throw new Error("Expected a research question.");
  }
  const hint = reviewEntryHint(request);
  if (hint) {
    return { text: hint };
  }
  if (isTradeHabitRequest(last.content)) {
    return { text: habitHint };
  }
  const {
    database,
    review,
    secConfigured,
    conversation,
    requestId,
    reportTools,
  } = options;
  const { messages, recentUserTexts } = modelHistory(
    request.messages.slice(0, -1),
    (text) =>
      isAllocationScenarioRequest(text) ||
      isPeriodicRequest(text) ||
      isPersonalMemoryRequest(text) ||
      isTradeHabitRequest(text)
  );
  const turn = {
    userText: last.content,
    recentUserTexts,
    ...(requestId ? { requestId } : {}),
  };
  const {
    read_preferences: _read,
    save_preference: _save,
    ...tools
  } = createChatTools(
    database,
    review,
    secConfigured,
    signal,
    turn,
    request.filing
  );
  if (isPersonalMemoryRequest(last.content)) {
    // Draft requests used to take precedence over tracking commands. Never
    // turn a mixed request into a mandate or send it to the note extractor.
    if (requestsResearchEdit(last.content.trim())) {
      return { text: memoryHint };
    }
    // A tracking command can explicitly refer to the owner's principles.
    // Only the existing local command parser may act on the unmodified turn.
    return replyToMandateCommand(turn, tools, () =>
      Promise.resolve({ text: memoryHint })
    );
  }
  const note = await handleResearchNote(
    database,
    request,
    turn,
    signal,
    (draftTools) =>
      conversation.extractResearchNote(
        last.content,
        draftTools,
        signal,
        reportTools
      )
  );
  if (note) {
    return note;
  }
  return replyToMandateCommand(turn, tools, () =>
    conversation.reply([...messages, last], tools, signal, reportTools)
  );
}
