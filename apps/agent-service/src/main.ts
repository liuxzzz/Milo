import { createAgentRuntime } from "@milo/agent";
import { enabledMandateSources } from "@milo/contracts";
import {
  assertLocalDatabaseTarget,
  createDatabase,
  createMandateRepository,
  historySyncRepository,
  holdingWatchRepository,
  periodicRepository,
} from "@milo/db";
import { createChatService } from "./chat-service.js";
import { parseServiceConfig } from "./config.js";
import { startHistoryWorker } from "./history-worker.js";
import { createHealthServer } from "./http.js";
import { startMandateWorker } from "./mandate-worker.js";
import { startPeriodicWorker } from "./periodic-worker.js";
import { drainAndClose } from "./shutdown.js";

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
  const shutdownChat = new AbortController();
  let service: Awaited<ReturnType<typeof createChatService>> | undefined;
  let server: ReturnType<typeof createHealthServer>;
  const closeResources = [() => database.close(), runtime.stop];
  try {
    if (config.chatToken) {
      service = await createChatService(
        config,
        database.db,
        runtime.review,
        () => logger.error("Failed to stop the previous chat runtime")
      );
    }
    server = createHealthServer({
      checkReady: runtime.checkReady,
      chatToken: config.chatToken,
      shutdownSignal: shutdownChat.signal,
      models: service?.models,
      chat: service?.chat,
    });
    await runtime.start();
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(config.port, config.host, () => {
        server.off("error", reject);
        resolve();
      });
    });
  } catch (error) {
    await drainAndClose(service ? [service.models.close] : [], closeResources);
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

    const closeHttp = () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
          } else {
            resolve();
          }
        });
        server.closeIdleConnections();
      });

    drainAndClose(
      [
        closeHttp,
        stopWorker,
        stopPeriodic,
        stopHistory,
        ...(service ? [service.drain, service.models.close] : []),
      ],
      closeResources
    )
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
