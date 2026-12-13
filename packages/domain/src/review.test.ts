import assert from "node:assert/strict";
import test from "node:test";
import { declineOutcome, pendingReviews } from "./review.js";

test("review queue prioritizes the owner's unanswered exception over newer routine filings", () => {
  const pending = { filedOn: "2026-10-01", latestDecision: null };
  const triggered = { ...pending, watch: { outcome: declineOutcome("down") } };
  const unknown = { ...pending, watch: { outcome: declineOutcome(undefined) } };
  const newer = {
    ...pending,
    filedOn: "2026-12-01",
    watch: { outcome: declineOutcome("flat") },
  };
  assert.equal(triggered.watch.outcome, "triggered");
  assert.equal(unknown.watch.outcome, "unknown");
  assert.equal(newer.watch.outcome, "clear");
  const active = {
    status: "active",
    findings: [
      newer,
      pending,
      unknown,
      triggered,
      { ...triggered, latestDecision: { assessment: "insufficient" } },
    ],
  };
  const queue = pendingReviews([
    active,
    { ...active, status: "paused" },
    { ...active, status: "stopped" },
  ]);
  assert.deepEqual(
    queue.map((entry) => entry.filing),
    [triggered, unknown, newer, pending]
  );
  assert.equal(active.findings[0], newer);
});
