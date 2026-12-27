import assert from "node:assert/strict";
import test from "node:test";
import {
  checkPeriodicReviews,
  startPeriodicWorker,
} from "./periodic-worker.js";

test("weekly failure does not hide monthly work and does not forward private error details", async () => {
  const now = new Date("2027-03-01T01:00Z");
  const errors: unknown[][] = [];
  const seen: string[] = [];
  const result = await checkPeriodicReviews(
    {
      tick: (cadence, time, period) => {
        assert.equal(time, now);
        const { start, end } = period(time.toISOString());
        seen.push(`${cadence}/${start}/${end}`);
        if (cadence === "weekly") {
          return Promise.reject(new Error("private-account"));
        }
        return Promise.resolve(true);
      },
    },
    now,
    new AbortController().signal,
    (...args) => errors.push(args)
  );
  assert.deepEqual(errors, [[]]);
  assert.equal(result, true);
  assert.deepEqual(seen, [
    "weekly/2027-02-22/2027-02-28",
    "monthly/2027-02-01/2027-02-28",
  ]);
});
test("shutdown waits for transactions in flight, aborts before calculation and never starts a second poll", async () => {
  let resume: (() => void) | undefined;
  const release = new Promise<void>((resolve) => {
    resume = resolve;
  });
  let attempted = 0;
  let cancelled = 0;
  let errors = 0;
  const stop = startPeriodicWorker(
    {
      tick: async (_cadence, _at, _period, build) => {
        attempted += 1;
        await release;
        assert.throws(
          () =>
            build({
              months: [],
              start: "2027-01-01",
              end: "2027-01-31",
              profile: { profile: null, revision: null },
            }),
          { name: "AbortError" }
        );
        cancelled += 1;
        return true;
      },
    },
    () => {
      errors += 1;
    }
  );
  assert.equal(attempted, 2);
  const closing = stop();
  assert.ok(resume);
  resume();
  await closing;
  await stop();
  assert.equal(attempted, 2);
  assert.equal(cancelled, 2);
  assert.equal(errors, 0);
});
