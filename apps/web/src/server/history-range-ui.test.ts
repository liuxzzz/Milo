import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { HistoryJob, HistoryPlan } from "@milo/contracts";
import {
  failureText,
  inProgress,
  precedingMonths,
  RangeErrorMessage,
  rangeAction,
} from "../components/assistant-ui/history-range-api";

const today = "2026-12-29";
const selection = { first: "2026-11", last: "2026-12" };
const plan: HistoryPlan = {
  ...selection,
  entries: [
    { month: selection.first, through: "2026-11-30", stored: null },
    {
      month: selection.last,
      through: today,
      stored: { through: today, revision: randomUUID() },
    },
  ],
};
const at = "2026-12-29T02:00:00.000Z";
const job: HistoryJob = {
  id: randomUUID(),
  plan,
  status: "waiting",
  completed: 0,
  startedAt: at,
  nextAt: at,
  failure: null,
};
const pending = { today, plan: null, job };
const { signal } = new AbortController();
test("only confirmation submits the preview and stop targets the original job; both read progress back", async (t) => {
  assert.equal(precedingMonths("2026-01", 3), "2025-11");
  assert.equal(precedingMonths("2026-12", 13), "2025-12");
  const stopped = { ...job, status: "stopped", nextAt: null };
  const responses = [
    { today, plan, job: null },
    job,
    pending,
    stopped,
    { ...pending, job: stopped },
  ];
  const sent: unknown[] = [];
  t.mock.method(globalThis, "fetch", (url: string, options: RequestInit) => {
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
    sent.push([
      url,
      options.method,
      typeof options.body === "string" ? JSON.parse(options.body) : null,
    ]);
    return Promise.resolve(Response.json(responses.shift()));
  });
  const load = await rangeAction({ kind: "load", selection }, signal);
  assert.deepEqual(load.plan, plan);
  assert.equal(load.job, null);
  const endpoint = "/api/ledger/history/sync";
  assert.deepEqual(sent, [
    [`${endpoint}?first=2026-11&last=2026-12`, "GET", null],
  ]);
  const saved = await rangeAction(
    { kind: "start", plan, expectedId: null },
    signal
  );
  assert.equal(saved.job?.id, job.id);
  assert.ok(inProgress(saved.job));
  const cancelled = await rangeAction({ kind: "stop", job }, signal);
  assert.equal(cancelled.job?.status, "stopped");
  assert.equal(inProgress(cancelled.job), false);
  assert.deepEqual(sent.slice(1), [
    [endpoint, "PUT", { expectedId: null, plan, confirm: true }],
    [endpoint, "GET", null],
    [endpoint, "PATCH", { id: job.id, confirm: true }],
    [endpoint, "GET", null],
  ]);
});
test("mismatched ranges, stale and partial receipts, or unsafe server errors cannot report success", async (t) => {
  const outputs = [
    Response.json({
      today,
      job: null,
      plan: {
        ...plan,
        entries: [
          plan.entries[0],
          { month: "2026-12", through: "2026-12-28", stored: null },
        ],
      },
    }),
    Response.json({ private: "secret" }, { status: 409 }),
    Response.json({
      ...job,
      id: randomUUID(),
      status: "stopped",
      nextAt: null,
    }),
    Response.json(job),
    Response.json({ ...pending, job: { ...job, id: randomUUID() } }),
    Response.json({ private: "secret" }, { status: 502 }),
  ];
  t.mock.method(globalThis, "fetch", () => Promise.resolve(outputs.shift()));
  const start = { kind: "start", plan, expectedId: null } as const;
  const safe = (error: unknown) =>
    error instanceof RangeErrorMessage && !error.message.includes("secret");
  await assert.rejects(rangeAction({ kind: "load", selection }, signal), safe);
  await assert.rejects(rangeAction(start, signal), safe);
  await assert.rejects(rangeAction({ kind: "stop", job }, signal), safe);
  await assert.rejects(rangeAction(start, signal), safe);
  await assert.rejects(rangeAction(start, signal), safe);
  assert.ok(
    failureText({
      ...job,
      status: "failed",
      nextAt: null,
      failure: "rate_limited",
    }).includes("2026-11")
  );
  assert.equal(outputs.length, 0);
});
