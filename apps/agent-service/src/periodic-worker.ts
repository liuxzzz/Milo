import { type PeriodicCadence, periodicCadenceSchema } from "@milo/contracts";
import type { holdingWatchRepository, periodicRepository } from "@milo/db";
import {
  buildPeriodicDigest,
  checkHoldingChanges,
  reviewWindow,
} from "@milo/domain";
import { startPollingWorker } from "./polling-worker.js";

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
  signal.throwIfAborted();
  const attempt = async (work: () => Promise<boolean>) => {
    try {
      signal.throwIfAborted();
      return await work();
    } catch {
      if (!signal.aborted) {
        onFailure();
      }
      return false;
    }
  };
  const check = (cadence: PeriodicCadence) =>
    attempt(() =>
      repository.tick(
        cadence,
        now,
        (dueAt) => reviewWindow(cadence, dueAt),
        (input) => {
          signal.throwIfAborted();
          return buildPeriodicDigest(input);
        }
      )
    );
  const jobs = periodicCadenceSchema.options.map(check);
  if (watch) {
    jobs.push(
      attempt(() =>
        watch.tick((input) => {
          signal.throwIfAborted();
          return checkHoldingChanges(input);
        })
      )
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
  return startPollingWorker({
    onFailure,
    failureDelay: 10_000,
    async poll(signal) {
      const progressed = await checkPeriodicReviews(
        repository,
        new Date(),
        signal,
        onFailure,
        watch
      );
      return progressed ? 500 : 10_000;
    },
  });
}
