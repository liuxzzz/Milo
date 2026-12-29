import assert from "node:assert/strict";
import test from "node:test";
import { periodicPlanSchema } from "@milo/contracts";
import { createDatabase } from "@milo/db";
import {
  GET as holdings,
  PUT as monitor,
  PATCH as readAlert,
} from "../app/api/periodic-reviews/holdings/route";
import { GET, PATCH, PUT } from "../app/api/periodic-reviews/route";
import { GET as unread } from "../app/api/periodic-reviews/unread/route";

const daily = {
  cadence: "daily",
  enabled: true,
  alertMode: "deviations",
  expectedRevision: null,
};

function request(
  method: string,
  input?: unknown,
  suffix = "",
  origin = "http://localhost:3000"
) {
  return new Request(`http://localhost:3000/api/periodic-reviews${suffix}`, {
    method,
    headers: { origin, "content-type": "application/json" },
    body: input === undefined ? null : JSON.stringify(input),
  });
}
async function rejects(pending: Promise<Response>, status: number) {
  const result = await pending;
  assert.equal(result.status, status);
  assert.equal(result.headers.get("cache-control"), "private, no-store");
  assert.equal(
    result.headers.get("cross-origin-resource-policy"),
    "same-origin"
  );
  assert.ok(!(await result.text()).includes("private-value"));
}
test("the owner check precedes both inbox reads and settings writes", async () => {
  const external = "https://example.org";
  await Promise.all([
    rejects(GET(request("GET", undefined, "", external)), 403),
    rejects(unread(request("GET", undefined, "/unread", external)), 403),
    rejects(PUT(request("PUT", daily, "", external)), 403),
    rejects(PATCH(request("PATCH", {}, "", external)), 403),
  ]);
});
test("an owner can opt in to daily deviation alerts with the latest 09:00 Beijing delivery", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2027-03-01T08:59:59.999+08:00"),
  });
  const local = createDatabase({
    connectionString: "postgresql://127.0.0.1:1/unused",
  });
  const runtime = globalThis as typeof globalThis & {
    miloLedgerDb?: typeof local | undefined;
  };
  const previous = runtime.miloLedgerDb;
  runtime.miloLedgerDb = local;
  t.after(async () => {
    runtime.miloLedgerDb = previous;
    await local.close();
  });
  // Echo the insert through Drizzle's row mapper without connecting.
  t.mock.method(local.pool, "connect", () =>
    assert.fail("Unexpected connection")
  );
  const insert = t.mock.method(
    local.pool,
    "query",
    (_sql: unknown, values: unknown[]) => Promise.resolve({ rows: [values] })
  );
  const response = await PUT(request("PUT", daily));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(insert.mock.callCount(), 1);
  const plan = periodicPlanSchema.parse(await response.json());
  assert.equal(plan.cadence, daily.cadence);
  assert.equal(plan.alertMode, daily.alertMode);
  assert.equal(plan.enabled, true);
  assert.equal(plan.nextDueAt, "2027-02-28T01:00:00.000Z");
});
test("no client-supplied owner, report contents, cursor ambiguity or delivery time", async () => {
  await Promise.all([
    ...[
      { cadence: "quarterly" },
      { enabled: "true" },
      { alertMode: "mail" },
      { ownerId: "private-value" },
      { nextDueAt: "2026-11-02T01:00:00.000Z" },
      { expectedRevision: undefined },
    ].map((extra) => rejects(PUT(request("PUT", { ...daily, ...extra })), 400)),
    rejects(GET(request("GET", undefined, "?before=private-value")), 400),
    rejects(GET(request("GET", undefined, "?ownerId=private-value")), 400),
    rejects(
      GET(
        request(
          "GET",
          undefined,
          "?before=7dbe42e5-d715-4195-a135-06a3dd4b3bdf&before=again"
        )
      ),
      400
    ),
    rejects(PATCH(request("PATCH", { id: crypto.randomUUID() })), 400),
    rejects(
      PATCH(
        request("PATCH", {
          id: crypto.randomUUID(),
          revision: crypto.randomUUID(),
          body: "private-value",
        })
      ),
      400
    ),
    rejects(PUT(request("PUT", { value: "private-value".repeat(100) })), 413),
  ]);
});

test("holding alerts require the owner, a single cursor and confirmed versioned settings", async () => {
  const input = { expectedRevision: null, enabled: true, confirm: true };
  const outside = "https://example.org";
  await Promise.all([
    rejects(holdings(request("GET", undefined, "/holdings", outside)), 403),
    rejects(monitor(request("PUT", input, "/holdings", outside)), 403),
    rejects(
      readAlert(
        request("PATCH", { id: crypto.randomUUID() }, "/holdings", outside)
      ),
      403
    ),
    rejects(
      holdings(request("GET", undefined, "/holdings?ownerId=private-value")),
      400
    ),
    rejects(
      holdings(request("GET", undefined, "/holdings?before=private-value")),
      400
    ),
    rejects(
      readAlert(
        request("PATCH", { id: crypto.randomUUID(), readAt: "private-value" })
      ),
      400
    ),
    ...[
      { expectedRevision: undefined },
      { ownerId: "private-value" },
      { confirm: false },
      { through: "private-value" },
    ].map((extra) =>
      rejects(monitor(request("PUT", { ...input, ...extra })), 400)
    ),
  ]);
});
