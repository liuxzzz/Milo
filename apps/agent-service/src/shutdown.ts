import type { ChatHandler } from "./chat-http.js";

// The HTTP deadline can end the response before an aborted workflow finishes
// its transaction. Keep both local and provider turns alive until they settle.
export function trackChat(reply: ChatHandler) {
  const active = new Set<ReturnType<ChatHandler>>();
  const chat: ChatHandler = async (...args) => {
    const result = reply(...args);
    active.add(result);
    try {
      return await result;
    } finally {
      active.delete(result);
    }
  };
  return { chat, drain: () => Promise.allSettled(active) };
}

type Cleanup = () => Promise<unknown>;

export async function drainAndClose(drain: Cleanup[], close: Cleanup[]) {
  const settle = (actions: Cleanup[]) =>
    Promise.allSettled(actions.map(async (action) => await action()));

  // Every user of the business pool and Mastra must settle, including when
  // another shutdown step fails. Release both resources in either case.
  const drained = await settle(drain);
  const released = await settle(close);
  if (
    [...drained, ...released].some((result) => result.status === "rejected")
  ) {
    throw new Error("Agent service shutdown failed");
  }
}
