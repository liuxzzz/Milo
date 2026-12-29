import type { IncomingMessage, ServerResponse } from "node:http";
import {
  type ChatRequest,
  type ChatResponse,
  chatBodyLimit,
  chatRequestIdHeader,
  chatRequestIdSchema,
  chatRequestSchema,
  chatResponseSchema,
} from "@milo/contracts";
import {
  authorized,
  isJson,
  observeRequest,
  readJsonBody,
  type ServiceAccess,
} from "./request.js";
import { sendJson } from "./responses.js";

export type ChatHandler = (
  body: ChatRequest,
  signal: AbortSignal,
  requestId?: string
) => Promise<ChatResponse>;
export interface ChatDependencies extends ServiceAccess {
  chat?: ChatHandler | undefined;
  chatTimeoutMs?: number;
}

export async function handleChat(
  request: IncomingMessage,
  response: ServerResponse,
  deps: ChatDependencies
) {
  if (request.method !== "POST") {
    response.setHeader("allow", "POST");
    return sendJson(response, 405, { error: "method_not_allowed" });
  }
  if (!deps.chatToken) {
    return sendJson(response, 503, { error: "chat_not_configured" });
  }
  if (!authorized(request.headers.authorization, deps.chatToken)) {
    return sendJson(response, 401, { error: "unauthorized" });
  }
  if (!deps.chat) {
    return sendJson(response, 503, { error: "chat_not_configured" });
  }
  if (!isJson(request)) {
    return sendJson(response, 415, { error: "unsupported_media_type" });
  }
  const id = chatRequestIdSchema
    .optional()
    .safeParse(request.headers[chatRequestIdHeader]);
  if (!id.success) {
    return sendJson(response, 400, { error: "invalid_chat_request" });
  }
  const body = await readJsonBody(request, chatBodyLimit);
  if (body.status === 413) {
    response.setHeader("connection", "close");
    return sendJson(response, body.status, { error: body.error });
  }
  const parsed = chatRequestSchema.safeParse(body.data);
  if (!parsed.success) {
    return sendJson(response, 400, { error: "invalid_chat_request" });
  }

  return runChat(parsed.data, response, deps.chat, id.data, deps);
}

async function runChat(
  body: ChatRequest,
  response: ServerResponse,
  chat: ChatHandler,
  requestId: string | undefined,
  deps: ChatDependencies
) {
  const { signal, timeout, dispose } = observeRequest(
    response,
    deps.chatTimeoutMs ?? 90_000,
    deps.shutdownSignal
  );
  let interrupt: (() => void) | undefined;
  try {
    signal.throwIfAborted();
    const aborted = new Promise<never>((_resolve, reject) => {
      interrupt = () => reject(new Error("Chat interrupted"));
      signal.addEventListener("abort", interrupt, { once: true });
    });
    const result = await Promise.race([chat(body, signal, requestId), aborted]);
    if (!response.destroyed) {
      sendJson(response, 200, chatResponseSchema.parse(result));
    }
  } catch {
    if (!response.destroyed) {
      if (timeout.aborted) {
        sendJson(response, 504, { error: "chat_timeout" });
      } else if (signal.aborted) {
        sendJson(response, 503, { error: "chat_unavailable" });
      } else {
        sendJson(response, 502, { error: "chat_provider_failed" });
      }
    }
  } finally {
    dispose();
    if (interrupt) {
      signal.removeEventListener("abort", interrupt);
    }
  }
}
