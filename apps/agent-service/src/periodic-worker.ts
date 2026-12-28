import { setTimeout as delay } from "node:timers/promises";
import { type PeriodicCadence, periodicCadenceSchema } from "@milo/contracts";
import type { periodicRepository } from "@milo/db";
import { buildPeriodicDigest, reviewWindow } from "@milo/domain";

type Repository = Pick<ReturnType<typeof periodicRepository>, "tick">;

// Each period uses one atomic transaction with a synchronous local calculation.
// An unavailable source or failure on one cadence cannot starve the others.
export async function checkPeriodicReviews(
  repository: Repository,
  now: Date,
  signal: AbortSignal,
  onFailure: () => void
) {
  const check = async (cadence: PeriodicCadence) => {
    signal.throwIfAborted();
    try {
      return await repository.tick(
        cadence,
        now,
        (dueAt) => reviewWindow(cadence, dueAt),
        (input) => {
          signal.throwIfAborted();
          return buildPeriodicDigest(input);
        }
      );
    } catch {
      if (!signal.aborted) {
        onFailure();
      }
      return false;
    }
  };
  const results = await Promise.all(periodicCadenceSchema.options.map(check));
  return results.some(Boolean);
}

export function startPeriodicWorker(
  repository: Repository,
  onFailure: () => void
) {
  const controller = new AbortController();
  const { signal } = controller;
  const loop = async () => {
    while (!signal.aborted) {
      // biome-ignore lint/performance/noAwaitInLoops: Drain consecutive offline periods in order without overlapping polls.
      const progressed = await checkPeriodicReviews(
        repository,
        new Date(),
        signal,
        onFailure
      );
      await delay(progressed ? 500 : 10_000, undefined, { signal });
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
