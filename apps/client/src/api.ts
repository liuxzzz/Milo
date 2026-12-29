import Taro from "@tarojs/taro";
import { createWorkspaceApi, type RequestOptions } from "./workspace-api";

export const canConnect = process.env.TARO_ENV === "h5";

function responseMessage(value: unknown) {
  if (typeof value !== "object" || value === null || !("error" in value)) {
    return "Milo 暂时无法完成请求，请重试。";
  }
  const { error } = value;
  if (typeof error === "string") {
    return error;
  }
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message;
  }
  return "Milo 暂时无法完成请求，请重试。";
}

async function send(path: string, options: RequestOptions) {
  if (!canConnect) {
    throw new Error("请在已授权的浏览器中打开 Milo。");
  }

  const response = await Taro.request<unknown>({
    url: path,
    method: options.method ?? "GET",
    ...(options.data ? { data: options.data } : {}),
    header: { "Content-Type": "application/json" },
    timeout: 120_000,
  }).catch(() => {
    throw new Error("暂时无法连接 Milo，请检查服务后重试。");
  });

  if (response.statusCode < 200 || response.statusCode >= 300) {
    throw new Error(responseMessage(response.data));
  }
  return response.data;
}

export function describeError(error: unknown) {
  return error instanceof Error ? error.message : "操作失败，请稍后重试。";
}

export function newRequestId() {
  // Web requests use cryptographic IDs for the server's idempotency keys.
  return globalThis.crypto.randomUUID();
}

export function openWebPage(url: string) {
  if (canConnect) {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export const api = createWorkspaceApi(send);
