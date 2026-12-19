import { timingSafeEqual } from "node:crypto";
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
import { sendJson } from "./responses.js";

type ChatHandler = (
  body: ChatRequest,
  signal: AbortSignal,
  requestId?: string
) => Promise<ChatResponse>;
export interface ChatDependencies {
  chat?: ChatHandler | undefined;
  chatTimeoutMs?: number;
  chatToken?: string | undefined;
  shutdownSignal?: AbortSignal;
}
export function authorized(header: string | undefined, token: string) {
  const actual = Buffer.from(header ?? "");
  const expected = Buffer.from(`Bearer ${token}`);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export async function readJsonBody(request: IncomingMessage, limit: number) {
  if (Number(request.headers["content-length"]) > limit) {
    return { error: "body_too_large", status: 413 } as const;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > limit) {
      return { error: "body_too_large", status: 413 } as const;
    }
    chunks.push(bytes);
  }
  try {
    const value: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))
    );
    return { data: value, status: 200 } as const;
  } catch {
    // Malformed JSON and malformed UTF-8 share the same public error.
  }
  return { error: "invalid_json", status: 400 } as const;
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
  if (
    request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !==
    "application/json"
  ) {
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
  const disconnected = new AbortController();
  const cancel = () => disconnected.abort();
  response.once("close", cancel);
  if (response.destroyed) {
    cancel();
  }
  const timeout = AbortSignal.timeout(deps.chatTimeoutMs ?? 90_000);
  const signals = [disconnected.signal, timeout];
  if (deps.shutdownSignal) {
    signals.push(deps.shutdownSignal);
  }
  const signal = AbortSignal.any(signals);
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
    response.off("close", cancel);
    if (interrupt) {
      signal.removeEventListener("abort", interrupt);
    }
  }
}
