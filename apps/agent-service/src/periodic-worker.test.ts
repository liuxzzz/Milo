import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import {
  checkPeriodicReviews,
  startPeriodicWorker,
} from "./periodic-worker.js";

for (const [failing, progressing] of [
  ["daily", "weekly"],
  ["weekly", "monthly"],
  ["monthly", "daily"],
] as const) {
  test(`${failing} failure does not hide ${progressing} work or forward private errors`, async () => {
    const now = new Date("2027-03-01T09:00:00+08:00");
    const errors: unknown[][] = [];
    const seen: string[] = [];
    const result = await checkPeriodicReviews(
      {
        tick: (cadence, time, period) => {
          assert.equal(time, now);
          const { start, end } = period(time.toISOString());
          seen.push(`${cadence}/${start}/${end}`);
          return cadence === failing
            ? Promise.reject(new Error("private-account"))
            : Promise.resolve(cadence === progressing);
        },
      },
      now,
      new AbortController().signal,
      (...args) => errors.push(args)
    );
    assert.deepEqual(errors, [[]]);
    assert.equal(result, true);
    assert.deepEqual(seen.sort(), [
      "daily/2027-02-28/2027-02-28",
      "monthly/2027-02-01/2027-02-28",
      "weekly/2027-02-22/2027-02-28",
    ]);
  });
}

test("daily catch-up uses the saved due date and does not fabricate weekend profit", async () => {
  const now = new Date("2027-03-03T01:00:00Z");
  const progressed = await checkPeriodicReviews(
    {
      tick: (cadence, _time, period, build) => {
        if (cadence !== "daily") {
          return Promise.resolve(false);
        }
        const { start, end, nextDueAt } = period("2027-03-01T01:00:00Z");
        assert.equal(start, "2027-02-28");
        assert.equal(end, start);
        assert.equal(nextDueAt, "2027-03-02T01:00:00.000Z");
        const report = build({
          start,
          end,
          profile: { profile: null, revision: null },
          months: [
            {
              month: "2027-02",
              through: end,
              revision: randomUUID(),
              importedAt: now.toISOString(),
              accounts: [
                {
                  externalId: "test",
                  name: "test",
                  kind: "stock",
                  currency: "CNY",
                  sourceAsOf: null,
                  transactions: [],
                  cleared: [],
                  cash: null,
                  profit: "123",
                  daily: [],
                  attribution: { total: "123", days: [], items: [] },
                },
              ],
            },
          ],
        });
        assert.equal(report.accounts[0]?.days, 0);
        assert.equal(report.accounts[0]?.profit, null);
        assert.ok(report.accounts[0]?.note.includes("不按零"));
        return Promise.resolve(true);
      },
    },
    now,
    new AbortController().signal,
    () => assert.fail("Unexpected review failure")
  );
  assert.equal(progressed, true);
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
  assert.equal(attempted, 3);
  const closing = stop();
  assert.ok(resume);
  resume();
  await closing;
  await stop();
  assert.equal(attempted, 3);
  assert.equal(cancelled, 3);
  assert.equal(errors, 0);
});

test("a failed holding check cannot interrupt the report queue or expose account details", async () => {
  const failures: unknown[][] = [];
  const seen: string[] = [];
  const result = await checkPeriodicReviews(
    {
      tick: (cadence) => {
        seen.push(cadence);
        return Promise.resolve(cadence === "daily");
      },
    },
    new Date(),
    new AbortController().signal,
    (...args) => failures.push(args),
    { tick: () => Promise.reject(new Error("private ledger")) }
  );
  assert.equal(result, true);
  assert.equal(seen.length, 3);
  assert.deepEqual(failures, [[]]);
});

test("a synchronous holding check failure still drains all periods and allows the next poll", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const failures: unknown[][] = [];
  let finishDaily: ((progressed: boolean) => void) | undefined;
  const pending = new Promise<boolean>((resolve) => {
    finishDaily = resolve;
  });
  let attempts = 0;
  let watches = 0;
  const stop = startPeriodicWorker(
    {
      tick: (cadence) => {
        attempts += 1;
        return cadence === "daily" ? pending : Promise.resolve(false);
      },
    },
    (...args) => failures.push(args),
    {
      tick: () => {
        watches += 1;
        if (watches === 1) {
          throw new Error("private ledger");
        }
        return Promise.resolve(false);
      },
    }
  );
  t.after(stop);
  await flush();
  t.mock.timers.tick(30_000);
  assert.equal(attempts, 3);
  assert.equal(watches, 1);
  assert.deepEqual(failures, [[]]);
  assert.ok(finishDaily);
  finishDaily(true);
  await flush();
  t.mock.timers.tick(500);
  await flush();
  assert.equal(attempts, 6);
  assert.equal(watches, 2);
  assert.deepEqual(failures, [[]]);
});
