import { Mastra } from "@mastra/core/mastra";
import type { FilingFollowUp, StoredFilingEvidence } from "@milo/contracts";
import { createResearchAgent } from "./agents/index.js";
import { createRuntimeStorage } from "./storage.js";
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
  const researcher = filingReview?.model
    ? createResearchAgent(filingReview.model)
    : undefined;
  const agents: Record<
    string,
    ReturnType<typeof createResearchAgent>
  > = researcher ? { filingResearcher: researcher } : {};
  const workflows = createWorkflows(filingReview, researcher);
  const database = createRuntimeStorage(databaseUrl, schemaName);
  const { storage } = database;
  const mastra = new Mastra({ agents, tools, workflows, storage });

  // Handle idle-client errors without exposing connection strings in our logs.
  database.onPoolError(() => {
    mastra.getLogger().error("An idle runtime database connection failed");
  });

  const lifecycle = createRuntimeLifecycle({
    probe: database.probe,
    // Mastra initializes its store before starting registered workers.
    startWorkers: () => mastra.startWorkers(),
    shutdown: () => mastra.shutdown({ drainTimeout: 5000 }),
    close: database.close,
  });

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
  return { mastra, storage, ...lifecycle, review };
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

interface RuntimeResources {
  close: () => Promise<void>;
  probe: () => Promise<unknown>;
  shutdown: () => Promise<unknown>;
  startWorkers: () => Promise<unknown>;
}

// Share a single startup attempt. Stop is terminal even if startup or a
// readiness probe is still waiting for PostgreSQL.
export function createRuntimeLifecycle(resources: RuntimeResources) {
  let ready = false;
  let startup: Promise<void> | undefined;
  let stopping: Promise<void> | undefined;

  function assertActive() {
    if (stopping) {
      throw new Error("A stopped runtime cannot be restarted");
    }
  }

  async function initialize() {
    await resources.probe();
    assertActive();
    await resources.startWorkers();
    assertActive();
    ready = true;
  }

  async function close() {
    // The caller of start receives the startup error. Cleanup must run either way.
    await startup?.catch(() => undefined);
    try {
      await resources.shutdown();
    } finally {
      await resources.close();
    }
  }

  return {
    async start() {
      assertActive();
      startup ??= initialize().catch((error: unknown) => {
        startup = undefined;
        throw error;
      });
      await startup;
    },
    async checkReady() {
      if (!ready) {
        return false;
      }
      await resources.probe();
      return ready;
    },
    stop() {
      ready = false;
      stopping ??= close();
      return stopping;
    },
  };
}
