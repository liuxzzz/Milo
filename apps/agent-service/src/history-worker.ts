import { setTimeout as delay } from "node:timers/promises";
import { localWebOrigin } from "@milo/agent";
import { historyStepSchema } from "@milo/contracts";
import type { historySyncRepository } from "@milo/db";

type Queue = Pick<ReturnType<typeof historySyncRepository>, "ready">;

// Web owns the ledger credential. Pass only an already confirmed job ID,
// never a token for THS, an arbitrary month, or financial records.
export async function checkHistoryQueue(
  queue: Queue,
  token: string,
  signal: AbortSignal
) {
  signal.throwIfAborted();
  const id = await queue.ready(new Date());
  if (!id) {
    return;
  }
  const origin = localWebOrigin();
  if (!(origin && token.trim())) {
    throw new Error("History worker unavailable");
  }
  signal.throwIfAborted();
  const response = await fetch(new URL("/api/internal/history-sync", origin), {
    method: "POST",
    cache: "no-store",
    redirect: "error",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(historyStepSchema.parse({ id })),
    signal: AbortSignal.any([signal, AbortSignal.timeout(150_000)]),
  });
  await response.body?.cancel();
  if (!response.ok) {
    throw new Error("History step unavailable");
  }
}
export function startHistoryWorker(
  queue: Queue,
  token: string | undefined,
  onFailure: () => void
) {
  const controller = new AbortController();
  const { signal } = controller;
  async function loop(value: string) {
    while (!signal.aborted) {
      let pause = 4000;
      try {
        // biome-ignore lint/performance/noAwaitInLoops: One step at a time, with the next period gated by the persisted cooldown.
        await checkHistoryQueue(queue, value, signal);
      } catch {
        if (signal.aborted) {
          return;
        }
        onFailure();
        pause = 20_000;
      }
      await delay(pause, undefined, { signal });
    }
  }
  const done = token
    ? loop(token).catch(() => {
        if (!signal.aborted) {
          onFailure();
        }
      })
    : Promise.resolve();
  return async () => {
    controller.abort();
    await done;
  };
}
