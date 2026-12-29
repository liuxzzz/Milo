import type { ChatRequest } from "@milo/contracts";
import {
  isAllocationScenarioRequest,
  isHoldScenarioRequest,
  isInvestigationRequest,
  isPeriodicRequest,
  isTradeTimingRequest,
} from "@milo/domain";

export const investigationHint =
  "请在「本机复盘」中选择已同步的月份，点「综合复盘」，或问「最近三个月亏损的原因是什么」。";
export const allocationHint =
  "请点「本机复盘」→「查看持仓分布」，再发起调仓试算。试算只在本机进行，不会下单。";
export const holdHint =
  "请点「本机复盘」选择已同步的月份，在「交易时间线」选定一笔股票卖出，再点「假如当时没卖」。";
export const periodicHint =
  "请打开「本机复盘」里的「定期复盘」查看报告或设置持仓变化提醒。确认后才会更改计划。";

// Local workflows handle both CSV and imported holdings. Remote modes must
// stop before choosing a model or reading any holdings for it.
export function reviewEntryHint(request: ChatRequest): string | undefined {
  const question = request.messages.at(-1)?.content ?? "";
  if (!request.local && isHoldScenarioRequest(question)) {
    return holdHint;
  }
  if (isPeriodicRequest(question)) {
    return periodicHint;
  }
  if (!request.local && isInvestigationRequest(question)) {
    return investigationHint;
  }
  if (!request.local && isAllocationScenarioRequest(question)) {
    return allocationHint;
  }
}

type Messages = ChatRequest["messages"];

// A truncated transcript may start with a private reply. A short follow-up
// can also look harmless on its own while its answer contains a scenario.
export function modelHistory(
  history: Messages,
  privateQuestion: (text: string) => boolean
) {
  const turns: { question: Messages[number]; replies: Messages }[] = [];
  for (const message of history) {
    if (message.role === "user") {
      turns.push({ question: message, replies: [] });
    } else {
      turns.at(-1)?.replies.push(message);
    }
  }
  const recentUserTexts: string[] = [];
  const messages: Messages = [];
  for (const { question, replies } of turns) {
    if (
      privateQuestion(question.content) ||
      isHoldScenarioRequest(question.content) ||
      isInvestigationRequest(question.content) ||
      replies.some(
        ({ content }) =>
          isInvestigationRequest(content) ||
          isTradeTimingRequest(content) ||
          isAllocationScenarioRequest(content) ||
          isHoldScenarioRequest(content)
      )
    ) {
      // Keep turnsSinceFiling aligned and stop "track it" from falling
      // through to a different issuer in an earlier public turn.
      recentUserTexts.push("");
    } else {
      recentUserTexts.push(question.content);
      messages.push(question, ...replies);
    }
  }
  return { messages, recentUserTexts };
}
