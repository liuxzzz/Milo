import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

export interface ServiceAccess {
  chatToken?: string | undefined;
  shutdownSignal?: AbortSignal;
}

export function isJson(request: IncomingMessage) {
  return (
    request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() ===
    "application/json"
  );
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

export function observeRequest(
  response: ServerResponse,
  timeoutMs: number,
  shutdownSignal?: AbortSignal
) {
  const disconnected = new AbortController();
  const cancel = () => disconnected.abort();
  response.once("close", cancel);
  if (response.destroyed) {
    cancel();
  }
  const timeout = AbortSignal.timeout(timeoutMs);
  const signals = [disconnected.signal, timeout];
  if (shutdownSignal) {
    signals.push(shutdownSignal);
  }
  const signal = AbortSignal.any(signals);
  return { signal, timeout, dispose: () => response.off("close", cancel) };
}
