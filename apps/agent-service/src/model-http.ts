import type { IncomingMessage, ServerResponse } from "node:http";
import {
  modelBodyLimit,
  modelErrorMessage,
  saveModelSchema,
  verifyModelSchema,
} from "@milo/contracts";
import {
  authorized,
  type ChatDependencies,
  readJsonBody,
} from "./chat-http.js";
import { type createModelSettings, ModelError } from "./model-settings.js";
import { sendJson } from "./responses.js";

type Models = Pick<
  Awaited<ReturnType<typeof createModelSettings>>,
  "status" | "list" | "save"
>;
export interface ModelDependencies
  extends Pick<ChatDependencies, "chatToken" | "shutdownSignal"> {
  models?: Models | undefined;
}

function fail(response: ServerResponse, status: number) {
  return sendJson(response, status, { error: modelErrorMessage(status) });
}

async function changeModel(
  request: IncomingMessage,
  models: Models,
  signal: AbortSignal
) {
  const body = await readJsonBody(request, modelBodyLimit);
  if (body.status !== 200) {
    throw new ModelError(body.status);
  }
  signal.throwIfAborted();
  if (request.method === "POST") {
    const result = verifyModelSchema.safeParse(body.data);
    if (!result.success) {
      throw new ModelError(400);
    }
    return models.list(result.data.apiKey, signal);
  }
  const result = saveModelSchema.safeParse(body.data);
  if (!result.success) {
    throw new ModelError(400);
  }
  return models.save(result.data.apiKey, result.data.model, signal);
}

export function handleModel(
  request: IncomingMessage,
  response: ServerResponse,
  deps: ModelDependencies
) {
  if (!(deps.chatToken && deps.models)) {
    return fail(response, 503);
  }
  if (!authorized(request.headers.authorization, deps.chatToken)) {
    return fail(response, 401);
  }
  if (request.method === "GET") {
    return sendJson(response, 200, deps.models.status());
  }
  if (request.method !== "POST" && request.method !== "PUT") {
    response.setHeader("allow", "GET, POST, PUT");
    return fail(response, 405);
  }
  if (
    request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !==
    "application/json"
  ) {
    return fail(response, 415);
  }
  return handleChange(request, response, deps.models, deps.shutdownSignal);
}

async function handleChange(
  request: IncomingMessage,
  response: ServerResponse,
  models: Models,
  shutdownSignal?: AbortSignal
) {
  const disconnected = new AbortController();
  const cancel = () => disconnected.abort();
  response.once("close", cancel);
  const timeout = AbortSignal.timeout(15_000);
  const signals = [disconnected.signal, timeout];
  if (shutdownSignal) {
    signals.push(shutdownSignal);
  }
  const signal = AbortSignal.any(signals);
  try {
    const result = await changeModel(request, models, signal);
    if (!response.destroyed) {
      sendJson(response, 200, result);
    }
  } catch (error) {
    if (!response.destroyed) {
      if (error instanceof ModelError) {
        if (error.status === 413) {
          response.setHeader("connection", "close");
        }
        return fail(response, error.status);
      }
      if (timeout.aborted) {
        return fail(response, 504);
      }
      fail(response, signal.aborted ? 503 : 502);
    }
  } finally {
    response.off("close", cancel);
  }
}
