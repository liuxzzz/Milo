import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { Agent } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import {
  type FilingMetric,
  metricSchema,
} from "../workflows/filing-metrics.js";

const localOrigin = "http://127.0.0.1:11434";
const localStatus = z.object({
  cloud: z.object({ disabled: z.literal(true) }),
});

/** Check the actual daemon before every model call, including follow-up tool results. */
export function guardedOllamaFetch(
  request: typeof fetch = fetch
): typeof fetch {
  return async (input, init) => {
    const target = input instanceof Request ? input.url : String(input);
    if (target !== `${localOrigin}/v1/chat/completions`) {
      throw new Error("Unapproved local model endpoint");
    }
    const deadline = AbortSignal.timeout(60_000);
    const signal = init?.signal
      ? AbortSignal.any([init.signal, deadline])
      : deadline;
    const status = await request(`${localOrigin}/api/status`, {
      redirect: "error",
      signal,
    });
    if (!(status.ok && localStatus.safeParse(await status.json()).success)) {
      throw new Error("Local model must disable cloud inference");
    }
    return request(input, { ...init, redirect: "error", signal });
  };
}

export function createResearchAgent(
  model: string,
  request: typeof fetch = fetch
) {
  const provider = createOpenAICompatible({
    name: "milo-local-ollama",
    baseURL: `${localOrigin}/v1`,
    fetch: guardedOllamaFetch(request),
  });
  return new Agent({
    id: "filing-researcher",
    name: "Milo Filing Researcher",
    instructions:
      "You are a financial filings researcher. Call read_evidence to look up the indicators needed for the investor's question. Choose only indicators relevant to the explicit mandate. Use personal preferences when the investor delegates that choice. Do not answer from memory.",
    model: provider.chatModel(model),
    defaultOptions: {
      maxSteps: 2,
      modelSettings: { temperature: 0, maxRetries: 0, maxOutputTokens: 320 },
    },
  });
}

export interface FilingCitation {
  id: string;
  statement: string;
}
const citation = z.object({ id: z.string(), statement: z.string() });
const references = z.object({ evidenceIds: z.array(z.string()).max(40) });

/** Only locally generated notes which were actually inspected can be published. */
export async function researchEvidence(
  agent: ReturnType<typeof createResearchAgent>,
  intent: {
    question: string;
    investmentProfile?:
      | { horizon: string; criteria: string }
      | null
      | undefined;
  },
  lookup: (metrics: FilingMetric[]) => FilingCitation[],
  signal: AbortSignal
) {
  const seen = new Map<string, FilingCitation>();
  const readEvidence = createTool({
    id: "read_evidence",
    description:
      "Fetch verified XBRL evidence from the current issuer filings for the chosen metrics. inventory means inventory balances, cash means cash balances, operatingCashFlow means net operating cash flow, revenue means reported sales, and grossMargin means gross profit divided by revenue.",
    inputSchema: z.object({ metrics: z.array(metricSchema).max(5) }),
    outputSchema: z.object({ evidence: z.array(citation) }),
    execute: ({ metrics }) => {
      const evidence = lookup([...new Set(metrics)]);
      for (const row of evidence) {
        seen.set(row.id, row);
      }
      return Promise.resolve({ evidence });
    },
  });
  const result = await agent.generate(
    JSON.stringify({
      question: intent.question,
      investmentProfile: intent.investmentProfile,
    }),
    {
      abortSignal: AbortSignal.any([signal, AbortSignal.timeout(80_000)]),
      toolsets: { filings: { read_evidence: readEvidence } },
      prepareStep: ({ stepNumber }) =>
        stepNumber === 0
          ? { toolChoice: { type: "tool", toolName: "read_evidence" } }
          : {
              toolChoice: "none",
              systemMessages: [
                {
                  role: "system",
                  content:
                    'Examine the tool result. Answer only with JSON {"evidenceIds":["<relevant ID returned by the tool>"]}. Never invent an ID. Use [] if none apply.',
                },
              ],
            },
    }
  );
  // The model's prose never enters the investment record. It can only choose
  // IDs whose values and source were established by the deterministic reader.
  let ids: string[];
  try {
    const parsed = references.parse(JSON.parse(result.text));
    ids = parsed.evidenceIds;
  } catch {
    // Some small local models return prose after using the tool. Preserve
    // only the evidence they actually retrieved; discard all prose.
    ids = Array.from(seen.keys());
  }
  return [...new Set(ids)].flatMap((id) => {
    const item = seen.get(id);
    return item ? [item] : [];
  });
}
