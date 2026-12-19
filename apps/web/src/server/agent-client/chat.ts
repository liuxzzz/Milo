import "server-only";
import { existsSync } from "node:fs";
import {
  type ChatRequest,
  chatBodyLimit,
  chatRequestIdHeader,
  chatRequestIdSchema,
  chatRequestSchema,
  chatResponseSchema,
} from "@milo/contracts";
import { LedgerHttpError } from "../ledger-access";

export async function readBoundedJson(
  request: Request,
  limit = chatBodyLimit
): Promise<unknown> {
  if (
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !==
    "application/json"
  ) {
    throw new LedgerHttpError(415, "json_required", "请使用 JSON 发送消息。");
  }
  const reader = request.body?.getReader();
  if (!reader) {
    throw new LedgerHttpError(400, "empty_request", "请先输入消息。");
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (
      let part = await reader.read();
      !part.done;
      // biome-ignore lint/performance/noAwaitInLoops: Enforce the byte limit before reading the next chunk.
      part = await reader.read()
    ) {
      size += part.value.length;
      if (size > limit) {
        await reader.cancel();
        throw new LedgerHttpError(
          413,
          "chat_too_large",
          "这段对话太长，请缩短消息后再试。"
        );
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    // JSON errors may contain private parts of the prompt.
  }
  return payload;
}

async function readChatInput(request: Request) {
  const result = chatRequestSchema.safeParse(await readBoundedJson(request));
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

export function agentEndpoint(path: "/chat" | "/model" = "/chat") {
  const url = URL.parse(
    process.env.MILO_AGENT_URL ||
      `http://127.0.0.1:${process.env.AGENT_PORT || "4111"}`
  );
  const compose =
    url?.origin === "http://agent-service:4111" && existsSync("/.dockerenv");
  if (
    !url ||
    url.username ||
    url.password ||
    !["http:", "https:"].includes(url.protocol) ||
    !(compose || ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname))
  ) {
    throw new LedgerHttpError(
      503,
      "invalid_agent_url",
      "请使用本机的 Agent 服务地址。"
    );
  }
  return new URL(path, url);
}

export async function generateChat(
  input: ChatRequest,
  requestId: string | null,
  signal: AbortSignal,
  send: typeof fetch = fetch
) {
  const token = process.env.MILO_CHAT_TOKEN;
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
