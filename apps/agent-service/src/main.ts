import { createAgentRuntime } from "@milo/agent";
import { enabledMandateSources } from "@milo/contracts";
import {
  assertLocalDatabaseTarget,
  createDatabase,
  createMandateRepository,
} from "@milo/db";
import { parseServiceConfig } from "./config.js";
import { createHealthServer } from "./http.js";
import { startMandateWorker } from "./mandate-worker.js";

const main = async () => {
  const config = parseServiceConfig(process.env);
  assertLocalDatabaseTarget(config.databaseUrl);
  const runtime = createAgentRuntime(config);
  const server = createHealthServer({ checkReady: runtime.checkReady });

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
    await runtime.stop();
    throw error;
  }

  const logger = runtime.mastra.getLogger();
  logger.info("Milo agent service listening", {
    host: config.host,
    port: config.port,
  });

  const database = createDatabase({
    connectionString: config.databaseUrl,
    onPoolError: () =>
      logger.error("An idle mandate database connection failed"),
  });
  const stopWorker = startMandateWorker(
    createMandateRepository(database.db),
    runtime.review,
    enabledMandateSources(config.filingReview.userAgent),
    () => logger.error("Unable to poll for scheduled mandates")
  );
  const stopServices = async () => {
    try {
      await stopWorker();
    } finally {
      await Promise.all([database.close(), runtime.stop()]);
    }
  };
  let shutdownStarted = false;
  const shutdown = () => {
    if (shutdownStarted) {
      return;
    }
    shutdownStarted = true;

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
