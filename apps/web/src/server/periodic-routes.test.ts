import assert from "node:assert/strict";
import test from "node:test";
import { GET, PATCH, PUT } from "../app/api/periodic-reviews/route";
import { GET as unread } from "../app/api/periodic-reviews/unread/route";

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
    rejects(PUT(request("PUT", {}, "", external)), 403),
    rejects(PATCH(request("PATCH", {}, "", external)), 403),
  ]);
});
test("no client-supplied owner, report contents, cursor ambiguity or delivery time", async () => {
  const input = {
    cadence: "weekly",
    enabled: true,
    alertMode: "all",
    expectedRevision: null,
  };
  await Promise.all([
    ...[
      { cadence: "daily" },
      { enabled: "true" },
      { alertMode: "mail" },
      { ownerId: "private-value" },
      { nextDueAt: "2026-11-02T01:00:00.000Z" },
      { expectedRevision: undefined },
    ].map((extra) => rejects(PUT(request("PUT", { ...input, ...extra })), 400)),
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
