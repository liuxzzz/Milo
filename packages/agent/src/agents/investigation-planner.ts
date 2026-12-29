import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { Agent } from "@mastra/core/agent";
import type { InvestigationScope } from "@milo/contracts";
import { z } from "zod";
import { guardedOllamaFetch } from "./index.js";

export type InvestigationStep = NonNullable<
  InvestigationScope["guided"]
>[number];
export type Finding =
  | "transactions"
  | "rule_deviation"
  | "flow_mismatch"
  | "flow_verified"
  | "daily_mismatch"
  | "daily_verified"
  | "unique_driver"
  | "drawdown"
  | "no_drawdown"
  | "no_nav"
  | "driver_traded"
  | "no_driver_trade"
  | "bad_day";
export type InvestigationPlanner = (
  state: {
    objective: InvestigationScope["objective"];
    available: InvestigationStep[];
    completed: InvestigationStep[];
    findings: Finding[];
  },
  signal: AbortSignal
) => Promise<InvestigationStep | undefined>;

// No question, account label, trade, amount, or rule text is interpolated.
// A local model can request one of the still-applicable read operations.
// Neither model prose nor additional tool arguments are used as evidence.
export function createInvestigationPlanner(
  model: string,
  request: typeof fetch = fetch
): InvestigationPlanner {
  const provider = createOpenAICompatible({
    name: "milo-investigation",
    baseURL: "http://127.0.0.1:11434/v1",
    fetch: guardedOllamaFetch(request),
    supportsStructuredOutputs: true,
  });
  const agent = new Agent({
    id: "local-investigation-planner",
    name: "Milo ledger investigation",
    instructions:
      "Choose the most useful NEXT read-only check for the review objective. Respond with a JSON object with one key step from the available list. attribution identifies gains and losses. cash separates transfers and profit. curve measures drawdown. When a unique_driver appears, focus inspects its trades. When drawdown appears, stress identifies worst days. Return only the JSON object.",
    model: provider.chatModel(model),
    defaultOptions: {
      maxSteps: 1,
      modelSettings: { temperature: 0, maxRetries: 0, maxOutputTokens: 120 },
    },
  });
  return async (state, signal) => {
    signal.throwIfAborted();
    if (!state.available.length) {
      return;
    }
    const schema = z.strictObject({ step: z.enum(state.available) });
    const result = await agent.generate(JSON.stringify(state), {
      abortSignal: signal,
      structuredOutput: { schema, jsonPromptInjection: false },
    });
    return schema.safeParse(result.object).data?.step;
  };
}
