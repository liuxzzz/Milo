import { localWebOrigin } from "@milo/agent";
import { historyStepSchema } from "@milo/contracts";
import type { historySyncRepository } from "@milo/db";
import { startPollingWorker } from "./polling-worker.js";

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
  const credential = token?.trim();
  if (!credential) {
    return () => Promise.resolve();
  }
  return startPollingWorker({
    onFailure,
    failureDelay: 20_000,
    async poll(signal) {
      await checkHistoryQueue(queue, credential, signal);
      return 4000;
    },
  });
}
