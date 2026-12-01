import assert from "node:assert/strict";

const webUrl =
  process.env.SMOKE_WEB_URL ?? `http://127.0.0.1:${process.env.PORT ?? 3000}`;
const agentUrl =
  process.env.SMOKE_AGENT_URL ??
  `http://127.0.0.1:${process.env.AGENT_PORT ?? 4111}`;

const probes = [
  { name: "Web liveness", url: new URL("/api/health", webUrl) },
  { name: "Agent liveness", url: new URL("/health/live", agentUrl) },
  { name: "Agent readiness", url: new URL("/health/ready", agentUrl) },
];

await Promise.all(
  probes.map(async ({ name, url }) => {
    const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
    assert.equal(response.status, 200, `${name} returned ${response.status}`);
    const body = await response.json();
    assert.equal(body.status, "ok", `${name} is not healthy`);
    process.stdout.write(`PASS ${name}\n`);
  })
);

const mandates = await fetch(new URL("/api/mandates", webUrl), {
  signal: AbortSignal.timeout(5000),
});
assert.equal(
  mandates.status,
  200,
  "Local owner could not open the mandates API"
);
const snapshot = await mandates.json();
assert.ok(
  Array.isArray(snapshot.mandates) &&
    typeof snapshot.workerConfigured === "boolean",
  "Unexpected response from the mandates API"
);
process.stdout.write(
  "PASS Local owner access and investment mandate storage\n"
);

const inbox = await fetch(new URL("/api/filing-inbox", webUrl), {
  signal: AbortSignal.timeout(5000),
});
assert.equal(inbox.status, 200, "Local owner could not open the filing inbox");
const page = await inbox.json();
assert.ok(
  Array.isArray(page.entries) &&
    page.entries.every((entry) => entry.isRead === false) &&
    (page.nextCursor === null || typeof page.nextCursor === "string"),
  "Unexpected response from the unread filing inbox"
);
process.stdout.write("PASS Local owner filing inbox\n");

const conversations = await fetch(new URL("/api/conversations", webUrl), {
  signal: AbortSignal.timeout(5000),
});
assert.equal(
  conversations.status,
  200,
  "Local owner could not open research conversations"
);
const directory = await conversations.json();
assert.ok(
  Array.isArray(directory.conversations) && Array.isArray(directory.tracking)
);
process.stdout.write("PASS Local research conversations and active mandates\n");
