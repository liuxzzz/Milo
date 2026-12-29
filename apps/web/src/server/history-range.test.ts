import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { POST } from "../app/api/internal/history-sync/route";
import { GET, PATCH, PUT } from "../app/api/ledger/history/sync/route";

const origin = "http://localhost:3000";
function request(
  method: string,
  body?: unknown,
  extra = "",
  site = origin,
  token = ""
) {
  return new Request(`${origin}/api/ledger/history/sync${extra}`, {
    method,
    headers: {
      "content-type": "application/json",
      origin: site,
      authorization: token,
    },
    body: body === undefined ? null : JSON.stringify(body),
  });
}
async function rejects(response: Promise<Response>, code: number) {
  const reply = await response;
  assert.equal(reply.status, code);
  assert.equal(reply.headers.get("cache-control"), "private, no-store");
  assert.ok(!(await reply.text()).includes("private-data"));
}
test("range sync separates private owner actions and the one-step internal callback", async (t) => {
  const prior = process.env.MILO_CHAT_TOKEN;
  t.after(() => {
    if (prior === undefined) {
      delete process.env.MILO_CHAT_TOKEN;
    } else {
      process.env.MILO_CHAT_TOKEN = prior;
    }
  });
  process.env.MILO_CHAT_TOKEN = " sample ";
  const id = randomUUID();
  const remote = "https://example.org";
  await Promise.all([
    rejects(GET(request("GET", undefined, "", remote)), 403),
    rejects(PUT(request("PUT", { confirm: true }, "", remote)), 403),
    rejects(PATCH(request("PATCH", { id, confirm: true }, "", remote)), 403),
    rejects(GET(request("GET", undefined, "?first=2026-02&last=2026-01")), 400),
    rejects(
      GET(
        request("GET", undefined, "?first=2026-01&last=2026-01&last=2026-01")
      ),
      400
    ),
    rejects(PUT(request("PUT", { confirm: false })), 400),
    rejects(PUT(request("PUT", { plan: "private-data".repeat(800) })), 413),
    rejects(PATCH(request("PATCH", { id, confirm: false })), 400),
    rejects(
      PATCH(request("PATCH", { id, confirm: true, owner: "private-data" })),
      400
    ),
    rejects(POST(request("POST", { id })), 403),
    rejects(POST(request("POST", { id }, "", origin, "Bearer other!")), 403),
    rejects(
      POST(
        request(
          "POST",
          { id, month: "private-data" },
          "",
          origin,
          "Bearer sample"
        )
      ),
      400
    ),
  ]);
  delete process.env.MILO_CHAT_TOKEN;
  await rejects(
    POST(request("POST", { id }, "", origin, "Bearer undefined")),
    403
  );
});
