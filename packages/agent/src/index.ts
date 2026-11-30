import { Mastra } from "@mastra/core/mastra";
import { PostgresStore } from "@mastra/pg";
import { Pool } from "pg";
import { createResearchAgent } from "./agents/index.js";
import { tools } from "./tools/index.js";
import {
  createWorkflows,
  type FilingReviewInput,
  type FilingReviewOptions,
} from "./workflows/index.js";

export interface AgentRuntimeOptions {
  databaseUrl: string;
  filingReview?: FilingReviewOptions;
  schemaName: string;
}

export const createAgentRuntime = ({
  databaseUrl,
  schemaName,
  filingReview,
}: AgentRuntimeOptions) => {
  const pool = new Pool({
    application_name: "milo-agent-service",
    connectionString: databaseUrl,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30_000,
    max: 5,
    query_timeout: 10_000,
  });

  const storage = new PostgresStore({
    id: "milo-mastra-storage",
    pool,
    schemaName,
  });

  const researcher = filingReview?.model
    ? createResearchAgent(filingReview.model)
    : undefined;
  const agents: Record<
    string,
    ReturnType<typeof createResearchAgent>
  > = researcher ? { filingResearcher: researcher } : {};
  const workflows = createWorkflows(filingReview, researcher);
  const mastra = new Mastra({ agents, tools, workflows, storage });

  // Handle idle-client errors without exposing connection strings in our logs.
  pool.on("error", () => {
    mastra.getLogger().error("An idle runtime database connection failed");
  });

  let started = false;
  let stopPromise: Promise<void> | undefined;

  const start = async () => {
    if (stopPromise) {
      throw new Error("A stopped runtime cannot be restarted");
    }

    if (started) {
      return;
    }

    await pool.query("SELECT 1");
    // Mastra 1.83 initializes storage before starting its registered workers.
    await mastra.startWorkers();
    started = true;
  };

  const checkReady = async () => {
    if (!started) {
      return false;
    }

    await pool.query("SELECT 1");
    return started;
  };

  const stop = () => {
    started = false;
    stopPromise ??= (async () => {
      try {
        await mastra.shutdown({ drainTimeout: 5000 });
      } finally {
        try {
          await storage.close();
        } finally {
          // PostgresStore never closes an externally supplied pool.
          await pool.end();
        }
      }
    })();
    return stopPromise;
  };

  const review = async (input: FilingReviewInput, signal: AbortSignal) => {
    const run = await mastra.getWorkflow("filingReview").createRun();
    signal.throwIfAborted();
    const cancel = () => run.abortController.abort();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const outcome = await run.start({ inputData: input });
      if (outcome.status !== "success") {
        throw new Error("SEC filing review did not complete");
      }
      return outcome.result;
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  };
  return { mastra, storage, start, checkReady, stop, review };
};

export type AgentRuntime = ReturnType<typeof createAgentRuntime>;
