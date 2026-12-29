import { conversationSummarySchema } from "@milo/contracts";

export class ConversationApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function conversationApi(
  path: string,
  body?: unknown,
  signal?: AbortSignal
): Promise<unknown> {
  const result = await fetch(`/api/conversations${path}`, {
    method: body === undefined ? "GET" : "POST",
    ...(body === undefined
      ? {}
      : {
          body: JSON.stringify(body),
          headers: { "Content-Type": "application/json" },
        }),
    cache: "no-store",
    signal: signal ?? null,
  });
  const data: unknown = await result.json();
  if (!result.ok) {
    throw new ConversationApiError(
      result.status,
      data &&
        typeof data === "object" &&
        "error" in data &&
        typeof data.error === "string"
        ? data.error
        : "未能读取本机对话，请重试。"
    );
  }
  return data;
}
export async function addConversation(id: string, signal?: AbortSignal) {
  return conversationSummarySchema.parse(
    await conversationApi("", { id }, signal)
  );
}
export function errorText(cause: unknown) {
  return cause instanceof ConversationApiError
    ? cause.message
    : "连接中断，请重试。";
}

// A slow page read must complete before the next poll. A fixed interval can
// invalidate every response on a connection slower than the polling period.
export function watchBusyConversation(
  reload: (signal: AbortSignal) => Promise<void>
) {
  const controller = new AbortController();
  async function poll() {
    await reload(controller.signal);
    if (!controller.signal.aborted) {
      timer = setTimeout(poll, 1500);
    }
  }
  let timer = setTimeout(poll, 1500);
  return () => {
    controller.abort();
    clearTimeout(timer);
  };
}
