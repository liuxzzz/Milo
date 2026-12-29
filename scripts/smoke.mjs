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

const model = await fetch(new URL("/api/model", webUrl), {
  signal: AbortSignal.timeout(5000),
});
assert.equal(
  model.status,
  200,
  "Model setup requires a shared MILO_CHAT_TOKEN"
);
const settings = await model.json();
assert.deepEqual(Object.keys(settings).sort(), [
  "configured",
  "model",
  "models",
]);
assert.ok(
  Array.isArray(settings.models) &&
    (settings.configured === true
      ? settings.models.includes(settings.model)
      : settings.configured === false && settings.model === null)
);
process.stdout.write("PASS Local model setup through Web and Agent\n");

const ledger = await fetch(new URL("/api/ledger/status", webUrl), {
  signal: AbortSignal.timeout(5000),
});
assert.equal(ledger.status, 200, "Could not read local ledger status");
const status = await ledger.json();
assert.deepEqual(Object.keys(status).sort(), [
  "authorized",
  "holdingCount",
  "importedAt",
  "source",
]);
assert.ok(
  typeof status.authorized === "boolean" &&
    Number.isSafeInteger(status.holdingCount) &&
    status.holdingCount >= 0
);
process.stdout.write("PASS Local ledger status without an external request\n");

const reviews = await fetch(new URL("/api/periodic-reviews", webUrl), {
  signal: AbortSignal.timeout(5000),
});
assert.equal(reviews.status, 200, "Could not open the periodic review inbox");
const reviewPage = await reviews.json().catch(() => null);
const cadences = new Set(["daily", "weekly", "monthly"]);
assert.ok(
  Array.isArray(reviewPage?.plans) &&
    reviewPage.plans.length <= cadences.size &&
    reviewPage.plans.every(
      (plan) =>
        cadences.has(plan?.cadence) &&
        typeof plan.enabled === "boolean" &&
        ["all", "deviations"].includes(plan.alertMode)
    ) &&
    Array.isArray(reviewPage.items) &&
    reviewPage.items.length <= 8 &&
    reviewPage.items.every(
      (item) =>
        cadences.has(item?.cadence) &&
        typeof item.id === "string" &&
        typeof item.alert === "boolean" &&
        ["missing", "ready"].includes(item.body?.kind)
    ) &&
    Number.isSafeInteger(reviewPage.unread) &&
    reviewPage.unread >= 0 &&
    (reviewPage.before === null ||
      (typeof reviewPage.before === "string" &&
        reviewPage.before === reviewPage.items.at(-1)?.id)),
  "Unexpected response from the periodic review inbox"
);
process.stdout.write("PASS Local periodic review inbox\n");

const reviewCount = await fetch(
  new URL("/api/periodic-reviews/unread", webUrl),
  {
    signal: AbortSignal.timeout(5000),
  }
);
assert.equal(
  reviewCount.status,
  200,
  "Could not read the periodic review count"
);
const badge = await reviewCount.json().catch(() => null);
assert.ok(
  Number.isSafeInteger(badge?.unread) &&
    badge.unread >= 0 &&
    Object.keys(badge).length === 1,
  "Expected only an unread periodic review count"
);
process.stdout.write("PASS Local periodic review unread count only\n");

const holdingsWatch = await fetch(
  new URL("/api/periodic-reviews/holdings", webUrl),
  { signal: AbortSignal.timeout(5000) }
);
assert.equal(holdingsWatch.status, 200, "Could not read local holding alerts");
const notifications = await holdingsWatch.json().catch(() => null);
assert.ok(
  typeof notifications?.watch?.enabled === "boolean" &&
    Number.isSafeInteger(notifications.watch.unread) &&
    notifications.watch.unread >= 0 &&
    Array.isArray(notifications.items) &&
    notifications.items.length <= 6,
  "Unexpected holding alert response"
);
process.stdout.write("PASS Local holding watch and alert inbox\n");

const range = await fetch(new URL("/api/ledger/history/sync", webUrl), {
  signal: AbortSignal.timeout(5000),
});
assert.equal(range.status, 200, "Could not read local monthly sync progress");
const progress = await range.json().catch(() => null);
assert.ok(
  typeof progress?.today === "string" &&
    progress.plan === null &&
    (progress.job === null || typeof progress.job?.status === "string"),
  "Unexpected monthly sync progress"
);
process.stdout.write(
  "PASS Local monthly sync progress without an external request\n"
);
