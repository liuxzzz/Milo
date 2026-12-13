import { setTimeout as delay } from "node:timers/promises";
import type { AgentRuntime } from "@milo/agent";
import type { FilingSource } from "@milo/contracts";
import type { createMandateRepository } from "@milo/db";

function reviewIssuer(source: FilingSource, issuerId: string) {
  if (source === "sec") {
    return { cik: issuerId };
  }
  if (issuerId !== "688981") {
    throw new Error("Unsupported SMIC issuer identifier");
  }
  return { source, issuerId } as const;
}

type Mandates = Pick<
  ReturnType<typeof createMandateRepository>,
  "claimDue" | "failCheck" | "completeCheck"
>;

export async function checkNextMandate(
  repository: Mandates,
  review: AgentRuntime["review"],
  sources: readonly FilingSource[],
  signal: AbortSignal
) {
  signal.throwIfAborted();
  const claim = await repository.claimDue(sources);
  if (!claim) {
    return false;
  }
  try {
    const prior = claim.reviewContext;
    const { findings, hasMore, followUps } = await review(
      {
        ...reviewIssuer(claim.source, claim.issuerId),
        question: claim.question,
        ...(claim.watchMetric && { watchMetric: claim.watchMetric }),
        latestAccession: claim.latestAccession,
        investmentProfile: claim.investmentProfile,
        ...(prior?.followUpQuestion && {
          followUp: {
            question: prior.followUpQuestion,
            afterFiledOn: prior.filedOn,
            evidence: claim.priorFilingEvidence,
          },
        }),
      },
      signal
    );
    signal.throwIfAborted();
    await repository.completeCheck(
      claim.id,
      claim.lease,
      findings,
      hasMore,
      followUps
    );
  } catch {
    // A pause, stop, or lease replacement fences both completion and failure writes.
    await repository.failCheck(claim.id, claim.lease);
  }
  return true;
}

export function startMandateWorker(
  repository: Mandates,
  review: AgentRuntime["review"],
  sources: readonly FilingSource[],
  onFailure: () => void
) {
  const controller = new AbortController();
  const { signal } = controller;
  const loop = async () => {
    while (!signal.aborted) {
      let interval = 10_000;
      try {
        // biome-ignore lint/performance/noAwaitInLoops: Keep one leased review in flight per worker.
        const processed = await checkNextMandate(
          repository,
          review,
          sources,
          signal
        );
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
