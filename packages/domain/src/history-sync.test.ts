import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  historyGaps,
  historyJobSchema,
  historyPlanSchema,
  startHistorySyncSchema,
} from "@milo/contracts";
import { planHistorySync, syncToday } from "./history-sync.js";

const now = new Date("2028-03-18T16:00:00Z");
const quarter = { first: "2028-01", last: "2028-03" };
const complete = {
  month: "2028-02",
  through: "2028-02-29",
  revision: randomUUID(),
};
const partial = {
  month: "2028-03",
  through: "2028-03-18",
  revision: randomUUID(),
};
test("a range only targets missing and short months, including leap days and the Shanghai date", () => {
  const plan = planHistorySync(quarter, [partial, complete], now);
  assert.ok(plan);
  assert.equal(syncToday(now), "2028-03-19");
  assert.deepEqual(historyGaps(plan), [
    { month: "2028-01", through: "2028-01-31", stored: null },
    {
      month: "2028-03",
      through: "2028-03-19",
      stored: { through: partial.through, revision: partial.revision },
    },
  ]);
  assert.equal(plan.entries[1]?.through, "2028-02-29");
  const before = planHistorySync(
    quarter,
    [partial],
    new Date(now.getTime() - 1)
  );
  assert.ok(before);
  assert.equal(historyGaps(before).at(-1)?.month, "2028-02");
  const clean = planHistorySync(
    { first: "2028-02", last: "2028-02" },
    [complete],
    now
  );
  assert.ok(clean);
  assert.deepEqual(historyGaps(clean), []);
  assert.equal(
    startHistorySyncSchema.safeParse({
      expectedId: null,
      plan: clean,
      confirm: true,
    }).success,
    false
  );
});
test("plan bounds reject ambiguous summaries, gaps, malformed ranges, future dates and forged progress", () => {
  const year = planHistorySync({ first: "2027-03", last: "2028-03" }, [], now);
  assert.equal(year?.entries.length, 13);
  for (const first of ["2027-02", "0000-11", "2028-06", "bad", "2028-3"]) {
    assert.equal(planHistorySync({ ...quarter, first }, [], now), null);
  }
  assert.equal(planHistorySync({ ...quarter, last: "2028-04" }, [], now), null);
  assert.equal(planHistorySync(quarter, [complete, complete], now), null);
  assert.equal(
    planHistorySync(quarter, [{ ...partial, through: "2028-03-20" }], now),
    null
  );
  const plan = planHistorySync(quarter, [complete], now);
  assert.ok(plan);
  const { entries } = plan;
  for (const extra of [
    { first: "bad" },
    { entries: entries.slice(1) },
    { entries: [...entries].reverse() },
    { entries: entries.slice(0, -1) },
    {
      entries: [{ ...entries[0], through: "2028-01-30" }, ...entries.slice(1)],
    },
  ]) {
    assert.equal(
      historyPlanSchema.safeParse({ ...plan, ...extra }).success,
      false
    );
  }
  const job = {
    id: randomUUID(),
    status: "waiting",
    completed: 0,
    startedAt: now.toISOString(),
    plan,
    nextAt: now.toISOString(),
    failure: null,
  };
  assert.ok(historyJobSchema.safeParse(job).success);
  for (const extra of [
    { completed: 2 },
    { completed: -1 },
    { status: "completed", nextAt: null },
    { failure: "secret" },
    { status: "failed", nextAt: null },
    { nextAt: null },
  ]) {
    assert.equal(
      historyJobSchema.safeParse({ ...job, ...extra }).success,
      false
    );
  }
});
