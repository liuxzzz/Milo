import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { Agent } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { guardedOllamaFetch } from "./index.js";

const schema = z.enum([
  "summary",
  "behavior",
  "calendar",
  "trades",
  "overview",
  "profit",
  "risk",
  "positions",
  "changes",
  "unknown",
]);
export type ReviewIntent = z.infer<typeof schema>;

// A model can select a read operation, never supply a fact, a date or an ID.
export function createLocalPlanner(
  model: string,
  request: typeof fetch = fetch
) {
  const provider = createOpenAICompatible({
    name: "milo-local-review",
    baseURL: "http://127.0.0.1:11434/v1",
    fetch: guardedOllamaFetch(request),
  });
  const agent = new Agent({
    id: "local-review-planner",
    name: "Milo local review planner",
    model: provider.chatModel(model),
    instructions:
      "为当前投资问题选择一个只读操作。不要计算，不要回答问题。遇到其他请求选 unknown。",
    defaultOptions: {
      maxSteps: 1,
      modelSettings: { maxRetries: 0, temperature: 0, maxOutputTokens: 180 },
    },
  });
  return async (
    question: string,
    signal: AbortSignal
  ): Promise<ReviewIntent> => {
    const choices: ReviewIntent[] = [];
    const select = createTool({
      id: "choose_review",
      description:
        "summary 阶段盈亏归因，behavior 操作得失，calendar 每日已实现损益，trades 历史成交记录，overview 当前组合体检，profit 持仓浮盈，risk 集中风险，positions 持仓明细，changes 两次快照变化，unknown 无关或不能核对。",
      inputSchema: z.strictObject({ intent: schema }),
      outputSchema: z.object({ selected: z.boolean() }),
      execute: ({ intent }) => {
        choices.push(intent);
        return Promise.resolve({ selected: true });
      },
    });
    try {
      await agent.generate(question, {
        abortSignal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
        toolChoice: "required",
        toolsets: { local: { choose_review: select } },
      });
    } catch {
      signal.throwIfAborted();
      return "unknown";
    }
    return choices.length === 1 ? (choices[0] ?? "unknown") : "unknown";
  };
}
