import { Mastra } from "@mastra/core/mastra";
import { PostgresStore } from "@mastra/pg";
import type { FilingFollowUp, StoredFilingEvidence } from "@milo/contracts";
import { Pool } from "pg";
import { createResearchAgent } from "./agents/index.js";
import { tools } from "./tools/index.js";
import {
  createWorkflows,
  type FilingReviewInput,
  type FilingReviewOptions,
} from "./workflows/index.js";
import type { SmicReviewInput } from "./workflows/smic.js";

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

  const review = (
    input: FilingReviewInput | SmicReviewInput,
    signal: AbortSignal
  ) => {
    if ("source" in input) {
      return executeReview(
        () => mastra.getWorkflow("smicReview").createRun(),
        input,
        signal
      );
    }
    return executeReview(
      () => mastra.getWorkflow("filingReview").createRun(),
      input,
      signal
    );
  };
  return { mastra, storage, start, checkReady, stop, review };
};

interface ReviewRun<Input> {
  abortController: AbortController;
  start: (options: { inputData: Input }) => Promise<{
    status: string;
    result?: {
      findings: StoredFilingEvidence[];
      hasMore: boolean;
      followUps?: FilingFollowUp[] | undefined;
    };
  }>;
}

async function executeReview<Input>(
  createRun: () => Promise<ReviewRun<Input>>,
  input: Input,
  signal: AbortSignal
) {
  signal.throwIfAborted();
  const run = await createRun();
  signal.throwIfAborted();
  const cancel = () => run.abortController.abort();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const outcome = await run.start({ inputData: input });
    if (outcome.status !== "success" || !outcome.result) {
      throw new Error("Filing review did not complete");
    }
    return outcome.result;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

export type AgentRuntime = ReturnType<typeof createAgentRuntime>;
export { createDeepSeekChat } from "./agents/chat.js";
export { createInvestigationPlanner } from "./agents/investigation-planner.js";
export { createLocalPlanner } from "./agents/local-planner.js";
export { refreshChatHoldings } from "./tools/refresh-holdings.js";
export { localWebOrigin } from "./tools/web-origin.js";
export { matchMetrics as matchSecMetrics } from "./workflows/filing-metrics.js";
export { localReview } from "./workflows/local-review.js";
export { outsideSmicQuarter } from "./workflows/smic-comparison.js";
export { matchSmicMetrics } from "./workflows/smic-metrics.js";
