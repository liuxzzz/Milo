import "server-only";
import {
  modelBodyLimit,
  modelListSchema,
  modelSettingsSchema,
  saveModelSchema,
  verifyModelSchema,
} from "@milo/contracts";
import { agentToken } from "../internal-auth";
import { LedgerHttpError } from "../ledger-access";
import { readBoundedJson } from "../request-body";
import { agentEndpoint } from "./endpoint";

export async function sendModelRequest(
  request: Request,
  send: typeof fetch = fetch
) {
  const token = agentToken();
  if (!token) {
    throw new LedgerHttpError(503, "missing_agent_token", "Agent 未配置。");
  }
  let body: string | undefined;
  if (request.method !== "GET") {
    const schema =
      request.method === "POST" ? verifyModelSchema : saveModelSchema;
    const result = schema.safeParse(
      await readBoundedJson(request, modelBodyLimit)
    );
    if (!result.success) {
      throw new LedgerHttpError(
        400,
        "invalid_model_request",
        "请检查模型设置。"
      );
    }
    body = JSON.stringify(result.data);
  }
  const deadline = AbortSignal.timeout(20_000);
  const response = await send(agentEndpoint("/model"), {
    method: request.method,
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.any([request.signal, deadline]),
    headers: {
      authorization: `Bearer ${token}`,
      ...(body && { "content-type": "application/json" }),
    },
    ...(body && { body }),
  }).catch(() => null);
  if (!response) {
    throw new LedgerHttpError(
      deadline.aborted ? 504 : 503,
      "model_unavailable",
      "无法连接 Agent。"
    );
  }
  if (!response.ok) {
    await response.body?.cancel();
    const status = response.status === 401 ? 503 : response.status;
    throw new LedgerHttpError(status, "model_request_failed", "模型设置失败。");
  }

  const schema =
    request.method === "POST" ? modelListSchema : modelSettingsSchema;
  const result = schema.safeParse(await response.json().catch(() => null));
  if (!result.success) {
    throw new LedgerHttpError(502, "invalid_model_response", "回复格式有误。");
  }
  return result.data;
}
