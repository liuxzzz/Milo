import "server-only";
import {
  type ChatRequest,
  chatBodyLimit,
  chatRequestIdHeader,
  chatRequestIdSchema,
  chatRequestSchema,
  chatResponseSchema,
} from "@milo/contracts";
import { agentToken } from "../internal-auth";
import { LedgerHttpError } from "../ledger-access";
import { readBoundedJson } from "../request-body";
import { agentEndpoint } from "./endpoint";

async function readChatInput(request: Request) {
  const result = chatRequestSchema.safeParse(
    await readBoundedJson(request, chatBodyLimit)
  );
  if (!result.success) {
    throw new LedgerHttpError(
      400,
      "invalid_chat",
      "消息格式有误，请缩短消息后重新发送。"
    );
  }
  return result.data;
}

export async function sendOwnerChat(
  request: Request,
  send: typeof fetch = fetch
) {
  const requestId = request.headers.get(chatRequestIdHeader);
  if (requestId !== null && !chatRequestIdSchema.safeParse(requestId).success) {
    throw new LedgerHttpError(
      400,
      "invalid_request_id",
      "这条消息的标识无效，请重新发送。"
    );
  }
  const input = await readChatInput(request);
  return generateChat(input, requestId, request.signal, send);
}

export async function generateChat(
  input: ChatRequest,
  requestId: string | null,
  signal: AbortSignal,
  send: typeof fetch = fetch
) {
  const token = agentToken();
  if (!token) {
    throw new LedgerHttpError(
      503,
      "chat_not_configured",
      "请先为本机 Web 和 Agent 设置相同的 MILO_CHAT_TOKEN。"
    );
  }
  const deadline = AbortSignal.timeout(120_000);
  const response = await send(agentEndpoint(), {
    method: "POST",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.any([signal, deadline]),
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      ...(requestId && { [chatRequestIdHeader]: requestId }),
    },
    body: JSON.stringify(input),
  }).catch(() => null);
  if (!response) {
    if (signal.aborted) {
      throw new LedgerHttpError(499, "chat_cancelled", "已停止本次对话。");
    }
    if (deadline.aborted) {
      throw new LedgerHttpError(504, "chat_timeout", "等待回复超时，请重试。");
    }
    throw new LedgerHttpError(
      503,
      "chat_unavailable",
      "暂时无法连接主机上的 Agent 服务。"
    );
  }
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401 || response.status === 503) {
      throw new LedgerHttpError(
        503,
        "chat_not_configured",
        "请检查本机 Agent 服务和对话密钥配置。"
      );
    }
    if (response.status === 504) {
      throw new LedgerHttpError(504, "chat_timeout", "等待回复超时，请重试。");
    }
    if (response.status === 429) {
      throw new LedgerHttpError(
        429,
        "chat_rate_limited",
        "服务当前请求较多，请稍后重试。"
      );
    }
    throw new LedgerHttpError(
      502,
      "chat_provider_failed",
      input.local
        ? "本机复盘未完成，请检查数据或稍后重试。"
        : "DeepSeek 本次未能完成回复，请稍后重试。"
    );
  }
  const result = chatResponseSchema.safeParse(
    await response.json().catch(() => null)
  );
  if (!result.success) {
    throw new LedgerHttpError(
      502,
      "invalid_response",
      "未收到有效回复，请重试。"
    );
  }
  return result.data;
}
