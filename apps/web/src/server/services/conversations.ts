import "server-only";
import {
  chatRequestIdSchema,
  chatRequestSchema,
  conversationMessageSchema,
  createConversationSchema,
} from "@milo/contracts";
import {
  beginConversationReply,
  ConversationError,
  createConversation,
  deliverConversationFiling,
  finishConversationReply,
  listConversations,
  readConversation,
} from "@milo/db";
import { chatPayload } from "../../lib/chat-context";
import { filingAnnouncement } from "../../lib/chat-filing";
import { generateChat, readBoundedJson } from "../agent-client/chat";
import {
  assertOwnerRequest,
  LedgerHttpError,
  ledgerJson,
} from "../ledger-access";
import { businessDatabase } from "./database";

export async function conversationRequest(
  request: Request,
  work: () => Promise<unknown>
) {
  try {
    assertOwnerRequest(request, request.method !== "GET");
    return ledgerJson(await work());
  } catch (error) {
    if (
      error instanceof ConversationError ||
      error instanceof LedgerHttpError
    ) {
      return ledgerJson({ error: error.message }, error.status);
    }
    return ledgerJson({ error: "暂时无法访问本机对话，请稍后重试。" }, 503);
  }
}
export function conversationId(value: string) {
  if (!chatRequestIdSchema.safeParse(value).success) {
    throw new ConversationError(400, "对话编号无效。");
  }
  return value;
}
export const directory = () => listConversations(businessDatabase());
export async function newConversation(request: Request) {
  const input = createConversationSchema.safeParse(
    await readBoundedJson(request, 850_000)
  );
  if (!input.success) {
    throw new ConversationError(400, "新对话内容无效。");
  }
  return createConversation(
    businessDatabase(),
    input.data.id,
    input.data.imported
  );
}
const digits = /^[1-9]\d{0,18}$/u;
export function conversationDetail(id: string, request: Request) {
  const token = new URL(request.url).searchParams.get("before");
  if (
    token !== null &&
    (!digits.test(token) || BigInt(token) > 9223372036854775807n)
  ) {
    throw new ConversationError(400, "历史消息位置无效。");
  }
  return readConversation(
    businessDatabase(),
    conversationId(id),
    token ? BigInt(token) : undefined
  );
}
export async function answerInConversation(id: string, request: Request) {
  const input = conversationMessageSchema.safeParse(
    await readBoundedJson(request)
  );
  if (!input.success) {
    throw new ConversationError(400, "消息格式无效。");
  }
  const db = businessDatabase();
  const claim = await beginConversationReply(
    db,
    conversationId(id),
    input.data
  );
  if (claim.saved) {
    return { turn: claim.saved };
  }
  const { turns, attempt } = claim;
  const turn = turns.at(-1);
  if (!turn) {
    throw new Error("Missing pending turn");
  }
  const context = chatPayload(turns);
  try {
    const reply = await generateChat(
      chatRequestSchema.parse(JSON.parse(context.body)),
      turn.id,
      request.signal
    );
    await finishConversationReply(db, id, attempt, turn, reply);
    return {
      turn: {
        ...turn,
        answer: reply.text,
        draftId: reply.draftId,
        charts: reply.charts,
        review: reply.review,
      },
      shortened: context.shortened,
    };
  } catch (error) {
    await finishConversationReply(db, id, attempt, turn);
    throw error;
  }
}
export function nextConversationUpdate(id: string) {
  return deliverConversationFiling(
    businessDatabase(),
    conversationId(id),
    filingAnnouncement
  );
}
