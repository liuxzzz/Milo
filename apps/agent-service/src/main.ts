import { homedir } from "node:os";
import { join } from "node:path";
import {
  createAgentRuntime,
  createDeepSeekChat,
  createInvestigationPlanner,
  createLocalPlanner,
  localReview,
} from "@milo/agent";
import { enabledMandateSources } from "@milo/contracts";
import {
  assertLocalDatabaseTarget,
  createDatabase,
  createLedgerRepository,
  createMandateRepository,
  createThsHistoryRepository,
  historySyncRepository,
  holdingWatchRepository,
  periodicRepository,
  readHoldingFilings,
  readInvestmentProfile,
  tradePriceRepository,
  tradeRepository,
} from "@milo/db";
import { isTradeHabitRequest } from "@milo/domain";
import { reviewEntryHint } from "./chat-privacy.js";
import { parseServiceConfig } from "./config.js";
import { startHistoryWorker } from "./history-worker.js";
import { replyToHoldings } from "./holdings-reply.js";
import { createHealthServer } from "./http.js";
import { startMandateWorker } from "./mandate-worker.js";
import { createModelSettings } from "./model-settings.js";
import { startPeriodicWorker } from "./periodic-worker.js";
import { habitHint, replyToResearch } from "./research-reply.js";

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

const main = async () => {
  const config = parseServiceConfig(process.env);
  assertLocalDatabaseTarget(config.databaseUrl);
  const runtime = createAgentRuntime(config);
  const logger = runtime.mastra.getLogger();
  const database = createDatabase({
    connectionString: config.databaseUrl,
    onPoolError: () =>
      logger.error("An idle mandate database connection failed"),
  });
  const models = config.chatToken
    ? await createModelSettings({
        directory:
          process.env.MILO_MODEL_DIR || join(homedir(), ".milo", "model"),
        fallback: config.chatModel,
        createChat: createDeepSeekChat,
        onCloseError: () =>
          logger.error("Failed to stop the previous chat runtime"),
      })
    : undefined;
  const investigate = config.filingReview.model
    ? createInvestigationPlanner(config.filingReview.model)
    : undefined;
  const plan = config.filingReview.model
    ? createLocalPlanner(config.filingReview.model)
    : undefined;
  const shutdownChat = new AbortController();
  const server = createHealthServer({
    checkReady: runtime.checkReady,
    chatToken: config.chatToken,
    shutdownSignal: shutdownChat.signal,
    models,
    chat: models
      ? (request, signal, requestId) => {
          const hint = reviewEntryHint(request);
          if (hint) {
            return Promise.resolve({ text: hint });
          }
          if (request.local) {
            return localReview(
              request,
              {
                filings: {
                  secConfigured: enabledMandateSources(
                    config.filingReview.userAgent
                  ).includes("sec"),
                  read: (query) => readHoldingFilings(database.db, query),
                },
                prices: () => tradePriceRepository(database.db, "local").read(),
                profile: () => readInvestmentProfile(database.db),
                history: (month) =>
                  createThsHistoryRepository(database.db).read("local", month),
                historyRange: (first, last) =>
                  createThsHistoryRepository(database.db).readRange(
                    "local",
                    first,
                    last
                  ),
                journal: () => tradeRepository(database.db, "local").read(),
                positionSnapshots: (start, end) =>
                  createLedgerRepository(database.db).positionSnapshots(
                    "local",
                    start,
                    end
                  ),
                snapshots: () =>
                  createLedgerRepository(database.db).recentSnapshots(
                    "local",
                    request.allocation ? 1 : 2
                  ),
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
              return replyToHoldings(
                request,
                signal,
                conversation,
                database.db
              );
            }
            return replyToResearch(request, signal, {
              conversation,
              database: database.db,
              review: runtime.review,
              secConfigured: !!config.filingReview.userAgent,
              requestId,
              reportTools: toolTrace(requestId),
            });
          });
        }
      : undefined,
  });
  const closeResources = () =>
    Promise.all([database.close(), runtime.stop(), models?.close()]);

  try {
    await runtime.start();
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(config.port, config.host, () => {
        server.off("error", reject);
        resolve();
      });
    });
  } catch (error) {
    await closeResources();
    throw error;
  }

  logger.info("Milo agent service listening", {
    host: config.host,
    port: config.port,
  });

  const stopWorker = startMandateWorker(
    createMandateRepository(database.db),
    runtime.review,
    enabledMandateSources(config.filingReview.userAgent),
    () => logger.error("Unable to poll for scheduled mandates")
  );
  const stopHistory = startHistoryWorker(
    historySyncRepository(database.db),
    config.chatToken,
    () => logger.error("Unable to advance ledger history sync")
  );
  const stopPeriodic = startPeriodicWorker(
    periodicRepository(database.db),
    () => logger.error("Unable to process scheduled ledger reviews"),
    holdingWatchRepository(database.db)
  );
  const stopServices = async () => {
    try {
      await Promise.all([stopWorker(), stopPeriodic(), stopHistory()]);
    } finally {
      await closeResources();
    }
  };
  let shutdownStarted = false;
  const shutdown = () => {
    if (shutdownStarted) {
      return;
    }
    shutdownStarted = true;
    shutdownChat.abort();

    const deadline = setTimeout(() => {
      logger.error("Agent service shutdown deadline exceeded");
      process.exit(1);
    }, 15_000);
    deadline.unref();

    const closeHttp = new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      });
      server.closeIdleConnections();
    });

    Promise.all([closeHttp, stopServices()])
      .then(() => {
        clearTimeout(deadline);
        logger.info("Milo agent service stopped");
      })
      .catch(() => {
        logger.error("Agent service shutdown failed");
        process.exit(1);
      });
  };

  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
};

main().catch((error: unknown) => {
  // Do not dump provider errors, environment variables, or connection strings.
  const message =
    error instanceof Error &&
    error.message.startsWith("Invalid agent service configuration:")
      ? error.message
      : "Agent service startup failed; check database availability and configuration";
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
