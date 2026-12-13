import {
  type ChatResponse,
  mandateIdSchema,
  mandateSchema,
} from "@milo/contracts";
import { z } from "zod";
import { parseChatMandateChange } from "./chat-change-mandate.js";
import { type ChatTurn, requestsWrite } from "./chat-intent.js";

const changeResult = z.object({
  outcome: z.string(),
  mandate: z
    .object({ id: mandateIdSchema, status: mandateSchema.shape.status })
    .nullish(),
  candidates: z
    .array(z.object({ id: mandateIdSchema, question: z.string() }))
    .max(5)
    .optional(),
  message: z.string().optional(),
});
const creationResult = z.object({
  status: z.string(),
  message: z.string().optional(),
  mandate: z
    .object({
      mandateId: mandateIdSchema,
      status: mandateSchema.shape.status,
      cadence: mandateSchema.shape.cadence,
      company: z.string(),
      reviewWhen: z.string().optional(),
    })
    .optional(),
});
const statuses = {
  active: "跟踪中",
  paused: "已暂停",
  stopped: "已结束",
} as const;
const unconfirmed = "未能核实这次委托操作的结果。请查询当前委托或重试。";

function changeReply(result: unknown, action: "pause" | "resume" | "stop") {
  const receipt = changeResult.safeParse(result);
  if (!receipt.success) {
    return unconfirmed;
  }
  const { outcome, mandate, candidates, message } = receipt.data;
  if (outcome === "already_applied" && mandate) {
    return `这条请求此前已处理。委托当前状态为${statuses[mandate.status]}，编号 \`${mandate.id}\`。`;
  }
  if (outcome === "changed" && mandate) {
    const status =
      mandate.status === "active" && action === "resume"
        ? "已恢复跟踪"
        : statuses[mandate.status];
    return `委托${status}。编号 \`${mandate.id}\`。`;
  }
  if (outcome === "ambiguous") {
    const options =
      candidates?.map((c) => `- ${c.question}（\`${c.id}\`）`).join("\n") ?? "";
    return `同一公司有多项委托，请在新消息中明确动作和委托编号。${options ? `\n\n${options}` : ""}`;
  }
  if (outcome === "missing") {
    return "没有找到符合条件的委托。可以先查看我的委托。";
  }
  if (outcome === "stopped") {
    return "该委托已经结束。如需再次跟踪，请新建委托。";
  }
  if (outcome === "conflict") {
    return "同一条消息已用于其他操作。请重新发送本次指令。";
  }
  return message || unconfirmed;
}
function creationReply(result: unknown) {
  const receipt = creationResult.safeParse(result);
  if (!receipt.success) {
    return unconfirmed;
  }
  const { status, mandate, message } = receipt.data;
  if (status === "recorded" && mandate) {
    const cadence = mandate.cadence === "daily" ? "每日" : "每周";
    const review = mandate.reviewWhen
      ? `如果${mandate.reviewWhen}，我会把这份披露列为优先复查。`
      : "";
    return `已记录${mandate.company}的${cadence}委托，当前状态为${statuses[mandate.status]}。${review}编号 \`${mandate.mandateId}\`。`;
  }
  return message || unconfirmed;
}

interface MandateTool {
  execute?: (
    input: Record<string, never>,
    context: Record<string, never>
  ) => unknown;
}

// These two tools derive every argument from the authenticated turn. Only their
// committed business result can confirm a change, even after a network retry.
export async function replyToMandateCommand(
  turn: ChatTurn,
  tools: { change_mandate: MandateTool; create_mandate: MandateTool },
  converse: () => Promise<ChatResponse>
): Promise<ChatResponse> {
  const change = parseChatMandateChange(turn.userText);
  const creation = requestsWrite("mandate", turn);
  if ((change || creation) && !turn.requestId) {
    return { text: "这条消息缺少操作编号。请重新发送委托指令。" };
  }
  if (change) {
    return {
      text: changeReply(
        await tools.change_mandate.execute?.({}, {}),
        change.action
      ),
    };
  }
  if (creation) {
    return {
      text: creationReply(await tools.create_mandate.execute?.({}, {})),
    };
  }
  return converse();
}
