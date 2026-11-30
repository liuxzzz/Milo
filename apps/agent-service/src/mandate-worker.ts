import { setTimeout as delay } from "node:timers/promises";
import type { AgentRuntime } from "@milo/agent";
import type { createMandateRepository } from "@milo/db";

type Mandates = Pick<
  ReturnType<typeof createMandateRepository>,
  "claimDue" | "failCheck" | "completeCheck"
>;

export async function checkNextMandate(
  repository: Mandates,
  review: AgentRuntime["review"],
  signal: AbortSignal
) {
  signal.throwIfAborted();
  const claim = await repository.claimDue();
  if (!claim) {
    return false;
  }
  try {
    const { findings, hasMore } = await review(
      {
        cik: claim.cik,
        question: claim.question,
        latestAccession: claim.latestAccession,
        investmentProfile: claim.investmentProfile,
      },
      signal
    );
    signal.throwIfAborted();
    await repository.completeCheck(claim.id, claim.lease, findings, hasMore);
  } catch {
    // A pause, stop, or lease replacement fences both completion and failure writes.
    await repository.failCheck(claim.id, claim.lease);
  }
  return true;
}

export function startMandateWorker(
  repository: Mandates,
  review: AgentRuntime["review"],
  onFailure: () => void
) {
  const controller = new AbortController();
  const { signal } = controller;
  const loop = async () => {
    while (!signal.aborted) {
      let interval = 10_000;
      try {
        // biome-ignore lint/performance/noAwaitInLoops: Keep one leased review in flight per worker.
        const processed = await checkNextMandate(repository, review, signal);
        if (processed) {
          interval = 500;
        }
      } catch {
        if (!signal.aborted) {
          onFailure();
        }
      }
      await delay(interval, undefined, { signal });
    }
  };
  const done = loop().catch(() => {
    if (!signal.aborted) {
      onFailure();
    }
  });
  return async () => {
    controller.abort();
    await done;
  };
}
