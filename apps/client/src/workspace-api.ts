import {
  type ConversationTurn,
  conversationDirectorySchema,
  conversationPageSchema,
  conversationReplySchema,
  conversationSummarySchema,
  createMandateSchema,
  filingInboxPageSchema,
  investmentProfileSchema,
  issuerThesisDirectorySchema,
  issuerThesisHistorySchema,
  ledgerStatusSchema,
  mandateListSchema,
  mandateResponseSchema,
  setFilingReadSchema,
} from "@milo/contracts";

interface Decoder<T> {
  safeParse: (
    value: unknown
  ) => { success: true; data: T } | { success: false };
}

export interface RequestOptions {
  data?: object;
  method?: "POST" | "PUT" | "PATCH";
}

type Send = (path: string, options: RequestOptions) => Promise<unknown>;

function before(cursor: string | undefined, separator = "?") {
  return cursor ? `${separator}before=${encodeURIComponent(cursor)}` : "";
}

export function createWorkspaceApi(send: Send) {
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

  return {
    inbox(scope: "unread" | "all", cursor?: string) {
      return request(
        `/api/filing-inbox?scope=${scope}${before(cursor, "&")}`,
        filingInboxPageSchema
      );
    },
    async readFiling(mandateId: string, accession: string, isRead: boolean) {
      const result = await request("/api/filing-inbox", setFilingReadSchema, {
        method: "PATCH",
        data: { mandateId, accession, isRead },
      });
      if (
        result.mandateId !== mandateId ||
        result.accession !== accession ||
        result.isRead !== isRead
      ) {
        throw new Error("无法核对这份披露的已读状态，请重新读取。");
      }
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
      return request(
        `/api/theses${before(cursor)}`,
        issuerThesisDirectorySchema
      );
    },
    async thesis(source: "sec" | "smic", issuerId: string) {
      const { entries } = await request(
        `/api/theses/${source}/${issuerId}`,
        issuerThesisHistorySchema
      );
      const [latest] = entries;
      if (!latest || latest.source !== source || latest.issuerId !== issuerId) {
        throw new Error("未能核对这家公司的投资理由，请重新读取。");
      }
      return latest;
    },
    ledgerStatus() {
      return request("/api/ledger/status", ledgerStatusSchema);
    },
    conversations() {
      return request("/api/conversations", conversationDirectorySchema);
    },
    async conversation(id: string, cursor?: string) {
      const page = await request(
        `/api/conversations/${id}${before(cursor)}`,
        conversationPageSchema
      );
      if (page.conversation.id !== id) {
        throw new Error("无法核对这段历史消息，请重新读取对话。");
      }
      return page;
    },
    async createConversation(id: string) {
      const created = await request(
        "/api/conversations",
        conversationSummarySchema,
        { method: "POST", data: { id } }
      );
      if (created.id !== id) {
        throw new Error("未能核对新对话，请重新读取。");
      }
    },
    async message(
      conversationId: string,
      turn: ConversationTurn,
      after: string | null
    ) {
      const { turn: reply } = await request(
        `/api/conversations/${conversationId}/messages`,
        conversationReplySchema,
        {
          method: "POST",
          data: {
            id: turn.id,
            question: turn.question,
            after,
            local: turn.local,
            historyMonth: turn.historyMonth,
            allocation: turn.allocation,
            holdingsOnly: turn.holdingsOnly,
          },
        }
      );
      if (
        !reply.answer ||
        reply.id !== turn.id ||
        reply.question !== turn.question ||
        reply.local !== turn.local ||
        reply.historyMonth !== turn.historyMonth ||
        reply.allocation !== turn.allocation ||
        reply.holdingsOnly !== turn.holdingsOnly
      ) {
        throw new Error("本次回答与问题不符，请重新读取对话。");
      }
    },
  };
}
