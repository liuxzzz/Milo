import { setTimeout as delay } from "node:timers/promises";
import { type PeriodicCadence, periodicCadenceSchema } from "@milo/contracts";
import type { holdingWatchRepository, periodicRepository } from "@milo/db";
import {
  buildPeriodicDigest,
  checkHoldingChanges,
  reviewWindow,
} from "@milo/domain";

type Watch = Pick<ReturnType<typeof holdingWatchRepository>, "tick">;
type Repository = Pick<ReturnType<typeof periodicRepository>, "tick">;

// Each period uses one atomic transaction with a synchronous local calculation.
// An unavailable source or failure on one cadence cannot starve the others.
export async function checkPeriodicReviews(
  repository: Repository,
  now: Date,
  signal: AbortSignal,
  onFailure: () => void,
  watch?: Watch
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
  const jobs = periodicCadenceSchema.options.map(check);
  if (watch) {
    jobs.push(
      watch
        .tick((input) => {
          signal.throwIfAborted();
          return checkHoldingChanges(input);
        })
        .catch(() => {
          if (!signal.aborted) {
            onFailure();
          }
          return false;
        })
    );
  }
  const results = await Promise.all(jobs);
  return results.some(Boolean);
}

export function startPeriodicWorker(
  repository: Repository,
  onFailure: () => void,
  watch?: Watch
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
        onFailure,
        watch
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
