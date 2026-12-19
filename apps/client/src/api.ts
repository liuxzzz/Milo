import {
  conversationDirectorySchema,
  conversationPageSchema,
  conversationReplySchema,
  createMandateSchema,
  filingInboxPageSchema,
  investmentProfileSchema,
  issuerThesisDirectorySchema,
  issuerThesisResponseSchema,
  ledgerAccountListSchema,
  mandateListSchema,
  mandateResponseSchema,
} from "@milo/contracts";
import Taro from "@tarojs/taro";

export const canConnect = process.env.TARO_ENV === "h5";

export interface Decoder<T> {
  safeParse: (
    value: unknown
  ) => { success: true; data: T } | { success: false };
}

interface RequestOptions {
  data?: object;
  method?: "POST" | "PUT" | "PATCH";
}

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

export class RequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(
  path: string,
  decoder: Decoder<T>,
  options: RequestOptions = {}
) {
  const response = await send(path, options);
  const result = decoder.safeParse(response);
  if (!result.success) {
    throw new Error("Milo 返回的数据格式有误，请刷新后重试。");
  }
  return result.data;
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
    throw new RequestError(response.statusCode, responseMessage(response.data));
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

export const api = {
  inbox(scope: "unread" | "all", cursor?: string) {
    const suffix = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
    return request(
      `/api/filing-inbox?scope=${scope}${suffix}`,
      filingInboxPageSchema
    );
  },
  async readFiling(mandateId: string, accession: string, isRead: boolean) {
    await send("/api/filing-inbox", {
      method: "PATCH",
      data: { mandateId, accession, isRead },
    });
  },
  mandates() {
    return request("/api/mandates", mandateListSchema);
  },
  createMandate(data: object) {
    const validated = createMandateSchema.safeParse(data);
    if (!validated.success) {
      throw new Error("请填写有效的发行人编号和跟踪问题。");
    }
    return request("/api/mandates", mandateResponseSchema, {
      method: "POST",
      data: validated.data,
    });
  },
  changeMandate(id: string, action: "pause" | "resume") {
    return request(`/api/mandates/${id}`, mandateResponseSchema, {
      method: "PATCH",
      data: { action },
    });
  },
  profile() {
    return request("/api/investment-profile", investmentProfileSchema);
  },
  saveProfile(data: object) {
    return request("/api/investment-profile", investmentProfileSchema, {
      method: "PUT",
      data,
    });
  },
  theses(cursor?: string) {
    const suffix = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
    return request(`/api/theses${suffix}`, issuerThesisDirectorySchema);
  },
  thesis(source: "sec" | "smic", issuerId: string) {
    return request(
      `/api/theses/${source}/${issuerId}`,
      issuerThesisResponseSchema
    );
  },
  accounts() {
    return request("/api/ledger/accounts", ledgerAccountListSchema);
  },
  conversations() {
    return request("/api/conversations", conversationDirectorySchema);
  },
  conversation(id: string, cursor?: string) {
    const suffix = cursor ? `?before=${encodeURIComponent(cursor)}` : "";
    return request(`/api/conversations/${id}${suffix}`, conversationPageSchema);
  },
  async createConversation(id: string) {
    await send("/api/conversations", { method: "POST", data: { id } });
  },
  message(
    conversationId: string,
    id: string,
    question: string,
    after: string | null,
    local: boolean
  ) {
    return request(
      `/api/conversations/${conversationId}/messages`,
      conversationReplySchema,
      {
        method: "POST",
        data: { id, question, after, ...(local ? { local: true } : {}) },
      }
    );
  },
};
