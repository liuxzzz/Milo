import type { ToolsInput } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import type { ChatResponse } from "@milo/contracts";
import { z } from "zod";
import {
  type ChatTurn,
  quotedPreference,
  requestsWrite,
} from "./chat-intent.js";
import type { createChatTools } from "./chat-tools.js";

type PreferenceTool = ReturnType<typeof createChatTools>["save_preference"];
const names = { horizon: "投资期限", criteria: "投资原则" } as const;
const preferenceTopic =
  /偏好|原则|原則|期限|投资风格|风險偏好|投资周期|preferences?|principles?|criteria|horizon|holding period/iu;
const remember = /记住|記住|记下|记一下|remember\b/iu;
const reading =
  /(?:保存|记住|記住)(?:的|过的|過的).{0,12}(?:有哪些|有什么|是什么|有多少)|(?:保存|记住)过(?:什么|哪些)/iu;
const receipt = z.object({
  field: z.enum(["horizon", "criteria"]),
  status: z.enum(["saved", "already_applied"]),
});
const placeholder =
  /^(?:我的|my )?(?:(?:投资|投資|investment )?(?:期限|原则|原則|偏好|风格|horizon|criteria|principles?|preferences?)|这个|这条|刚才的|this|that)[。.!！]?$/iu;
const clarify = "请告诉我要记住的投资原则或投资期限，以及要保存的具体内容。";
const unavailable = "未能核实这次偏好保存的结果。请查询当前投资偏好，或重试。";

export async function handleChatPreferenceCommand(
  turn: ChatTurn,
  tools: {
    save_preference: Pick<
      PreferenceTool,
      "inputSchema" | "execute" | "description"
    >;
  },
  converse: (tools: ToolsInput) => Promise<ChatResponse>
): Promise<ChatResponse | null> {
  if (
    !requestsWrite("preference", turn) ||
    reading.test(turn.userText) ||
    requestsWrite("refresh", turn) ||
    !(preferenceTopic.test(turn.userText) || remember.test(turn.userText))
  ) {
    return null;
  }
  if (!turn.requestId) {
    return { text: "这条消息缺少操作编号，请重新发送保存指令。" };
  }

  const original = tools.save_preference;
  const { inputSchema } = original;
  if (!inputSchema) {
    return { text: unavailable };
  }
  let execution: Promise<unknown> | undefined;
  let edit: { field: keyof typeof names; value: string } | undefined;
  const observed = createTool({
    id: "save_preference",
    description:
      original.description +
      " 若缺少明确的字段或内容，询问用户。每轮只能保存一项。",
    inputSchema,
    execute: (input, context) => {
      if (
        execution ||
        input.value === turn.userText.trim() ||
        placeholder.test(input.value) ||
        !quotedPreference(turn, input.value)
      ) {
        return Promise.resolve({ status: "needs_clarification" });
      }
      edit = input;
      execution = Promise.resolve(original.execute?.(input, context));
      return execution;
    },
  });

  try {
    await converse({ save_preference: observed });
  } catch {
    // Model synthesis may fail after a successful transaction. The local receipt still determines the reply.
    if (!execution) {
      return { text: unavailable };
    }
  }
  if (!(execution && edit)) {
    return { text: clarify };
  }
  const result = await execution.catch(() => undefined);
  const saved = receipt.safeParse(result);
  if (!saved.success || saved.data.field !== edit.field) {
    return { text: unavailable };
  }
  const label = names[edit.field];
  return {
    text:
      saved.data.status === "already_applied"
        ? `这条${label}已有保存记录。`
        : `已保存${label}。\n\n${edit.value}`,
  };
}
