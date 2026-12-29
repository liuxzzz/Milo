import { homedir } from "node:os";
import { join } from "node:path";
import {
  type AgentRuntime,
  createDeepSeekChat,
  createInvestigationPlanner,
  createLocalPlanner,
  localReview,
} from "@milo/agent";
import { enabledMandateSources } from "@milo/contracts";
import {
  type createDatabase,
  createLedgerRepository,
  createThsHistoryRepository,
  readHoldingFilings,
  readInvestmentProfile,
  tradePriceRepository,
  tradeRepository,
} from "@milo/db";
import { isTradeHabitRequest } from "@milo/domain";
import type { ChatHandler } from "./chat-http.js";
import { reviewEntryHint } from "./chat-privacy.js";
import type { parseServiceConfig } from "./config.js";
import { replyToHoldings } from "./holdings-reply.js";
import { createModelSettings } from "./model-settings.js";
import { habitHint, replyToResearch } from "./research-reply.js";
import { trackChat } from "./shutdown.js";

// Only the isolated, synthetic evaluation enables a trace of executed tool names.
function toolTrace(requestId?: string) {
  return process.env.MILO_EVAL_TRACE === "1" && requestId
    ? (toolsUsed: string[]) => {
        process.stdout.write(
          `MILO_EVAL ${JSON.stringify({ requestId, tools: toolsUsed })}\n`
        );
      }
    : undefined;
}

export async function createChatService(
  config: ReturnType<typeof parseServiceConfig>,
  db: ReturnType<typeof createDatabase>["db"],
  review: AgentRuntime["review"],
  onCloseError: () => void
) {
  const ledger = createLedgerRepository(db);
  const history = createThsHistoryRepository(db);
  const secConfigured = enabledMandateSources(
    config.filingReview.userAgent
  ).includes("sec");
  const investigate = config.filingReview.model
    ? createInvestigationPlanner(config.filingReview.model)
    : undefined;
  const plan = config.filingReview.model
    ? createLocalPlanner(config.filingReview.model)
    : undefined;
  const models = await createModelSettings({
    directory: process.env.MILO_MODEL_DIR || join(homedir(), ".milo", "model"),
    fallback: config.chatModel,
    createChat: createDeepSeekChat,
    onCloseError,
  });
  const reply: ChatHandler = (request, signal, requestId) => {
    const hint = reviewEntryHint(request);
    if (hint) {
      return Promise.resolve({ text: hint });
    }
    if (request.local) {
      return localReview(
        request,
        {
          filings: {
            secConfigured,
            read: (query) => readHoldingFilings(db, query),
          },
          prices: () => tradePriceRepository(db, "local").read(),
          profile: () => readInvestmentProfile(db),
          history: (month) => history.read("local", month),
          historyRange: (first, last) =>
            history.readRange("local", first, last),
          journal: () => tradeRepository(db, "local").read(),
          positionSnapshots: (start, end) =>
            ledger.positionSnapshots("local", start, end),
          snapshots: () =>
            ledger.recentSnapshots("local", request.allocation ? 1 : 2),
          plan,
          investigate,
        },
        signal
      );
    }
    return models.use((conversation) => {
      if (!conversation) {
        if (isTradeHabitRequest(request.messages.at(-1)?.content ?? "")) {
          return Promise.resolve({ text: habitHint });
        }
        return Promise.resolve({
          text: "请在模型设置中填写 DeepSeek API Key。",
        });
      }
      if (request.holdingsOnly) {
        return replyToHoldings(request, signal, conversation, db);
      }
      return replyToResearch(request, signal, {
        conversation,
        database: db,
        review,
        secConfigured,
        requestId,
        reportTools: toolTrace(requestId),
      });
    });
  };
  return { models, ...trackChat(reply) };
}
