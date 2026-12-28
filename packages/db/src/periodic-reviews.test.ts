import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import {
  type PeriodicDigest,
  type PeriodicEdition,
  periodicInboxSchema,
  type ThsMonth,
} from "@milo/contracts";
import { eq } from "drizzle-orm";
import {
  createDatabase,
  createThsHistoryRepository,
  periodicRepository,
} from "./index.js";
import {
  investmentProfiles,
  periodicEditions,
  periodicPlans,
  thsMonths,
} from "./schema.js";
import { migrateTestDatabase } from "./test-migrations.js";

const connectionString = process.env.MILO_TEST_DATABASE_URL;
const skip = connectionString
  ? false
  : "Set MILO_TEST_DATABASE_URL to an isolated database.";
const firstDue = "2027-01-04T01:00:00.000Z";
const weekly = {
  cadence: "weekly",
  enabled: true,
  alertMode: "deviations",
  expectedRevision: null,
} as const;
const daily = { ...weekly, cadence: "daily" } as const;
const never = () => assert.fail("Unexpected periodic calculation");
type Builder = Parameters<ReturnType<typeof periodicRepository>["tick"]>[3];

function previousDay(when: string) {
  const due = Date.parse(when);
  const date = new Date(due - 86_400_000).toISOString().slice(0, 10);
  return {
    start: date,
    end: date,
    nextDueAt: new Date(due + 86_400_000).toISOString(),
  };
}
function week(when: string) {
  const day = (days: number) =>
    new Date(Date.parse(when) + days * 86_400_000).toISOString();
  return {
    start: day(-7).slice(0, 10),
    end: day(-1).slice(0, 10),
    nextDueAt: day(7),
  };
}
function previousMonth() {
  return {
    start: "2026-12-01",
    end: "2026-12-31",
    nextDueAt: "2027-02-01T01:00:00.000Z",
  };
}
const digest: Builder = ({ months, profile }) => ({
  profileRevision: profile.revision,
  sources: months.map(({ month, through, revision, importedAt }) => ({
    month,
    through,
    revision,
    importedAt,
  })),
  accounts: [
    {
      number: 1,
      kind: "stock",
      currency: null,
      days: 0,
      profit: null,
      difference: null,
      reconciled: false,
      gain: null,
      loss: null,
      note: "",
    },
  ],
  habits: null,
  warnings: ["未核对"],
});
function deviations(date: string): PeriodicDigest["habits"] {
  return {
    buys: 2,
    sells: 0,
    activeDays: 1,
    peak: { date, count: 2 },
    repeated: 0,
    both: 0,
    excluded: 0,
    checked: 1,
    skipped: 0,
    deviations: 1,
    examples: [
      { number: 1, kind: "day", date, count: 2, limit: 1, account: null },
    ],
  };
}
const ref = ({ id, revision }: PeriodicEdition) => ({ id, revision });

async function fixture(t: TestContext) {
  assert.ok(connectionString);
  const database = createDatabase({ connectionString });
  const { db } = database;
  const ownerId = randomUUID();
  t.after(async () => {
    try {
      await db
        .delete(periodicEditions)
        .where(eq(periodicEditions.ownerId, ownerId));
      await db.delete(periodicPlans).where(eq(periodicPlans.ownerId, ownerId));
      await db.delete(thsMonths).where(eq(thsMonths.ownerId, ownerId));
      await db
        .delete(investmentProfiles)
        .where(eq(investmentProfiles.ownerId, ownerId));
    } finally {
      await database.close();
    }
  });
  await migrateTestDatabase(database);
  const repo = periodicRepository(db, ownerId);
  const books = createThsHistoryRepository(db);
  function sync(through: string, revision: string | null = null) {
    const next: ThsMonth = {
      month: through.slice(0, 7),
      through,
      accounts: [
        {
          externalId: "private-account",
          name: "private-name",
          kind: "stock",
          currency: null,
          sourceAsOf: null,
          transactions: [],
          cleared: [],
          daily: [],
          cash: null,
          profit: null,
        },
      ],
    };
    return books.save(ownerId, next, new Date(through), revision);
  }
  return { db, ownerId, repo, sync };
}

test("cadences are opt-in and independent; competing saves and workers serialize per plan", {
  skip,
}, async (t) => {
  const { db, ownerId, repo, sync } = await fixture(t);
  const now = new Date(firstDue);
  assert.deepEqual(await repo.inbox(), {
    plans: [],
    items: [],
    before: null,
    unread: 0,
  });
  assert.equal(await repo.tick("daily", now, never, never), false);
  assert.equal(await repo.tick("weekly", now, never, never), false);
  const settings = await Promise.all([
    repo.save(weekly, firstDue),
    repo.save(weekly, firstDue),
  ]);
  const [saved] = settings.filter(Boolean);
  assert.ok(saved);
  assert.equal(settings.filter(Boolean).length, 1);
  assert.equal(
    await repo.tick("weekly", new Date(now.getTime() - 1), never, never),
    false
  );
  const monthly = await repo.save(
    { ...weekly, cadence: "monthly", alertMode: "all" },
    "2027-01-01T01:00:00.000Z"
  );
  assert.ok(monthly);
  assert.ok(await repo.save(daily, firstDue));
  await sync("2026-12-31");
  await sync("2027-01-03");
  await db.transaction(async (tx) => {
    await tx
      .select()
      .from(periodicPlans)
      .where(eq(periodicPlans.revision, saved.revision))
      .for("update");
    assert.equal(await repo.tick("weekly", now, never, never), false);
    assert.equal(await repo.tick("monthly", now, previousMonth, digest), true);
    assert.equal(await repo.tick("daily", now, previousDay, digest), true);
  });
  const results = await Promise.all(
    Array.from({ length: 6 }, () => repo.tick("weekly", now, week, digest))
  );
  assert.equal(results.filter(Boolean).length, 1);
  const inbox = periodicInboxSchema.parse(await repo.inbox());
  assert.equal(inbox.plans.length, 3);
  assert.equal(inbox.items.length, 3);
  assert.equal(inbox.unread, 1);
  assert.equal(inbox.items.find((e) => e.cadence === "daily")?.alert, false);
  assert.equal(inbox.items.find((e) => e.cadence === "weekly")?.alert, false);
  assert.equal(inbox.items.find((e) => e.cadence === "monthly")?.alert, true);
  const changed = await repo.save(
    { ...weekly, expectedRevision: saved.revision, alertMode: "all" },
    firstDue
  );
  assert.ok(changed);
  assert.equal(changed.nextDueAt, week(firstDue).nextDueAt);
  assert.notEqual(changed.revision, saved.revision);
  assert.equal(
    await repo.save(
      { ...weekly, expectedRevision: saved.revision, enabled: false },
      firstDue
    ),
    null
  );
  assert.equal(await repo.tick("weekly", now, never, never), false);
  assert.deepEqual((await repo.inbox()).items, inbox.items);
  assert.equal(
    (
      await db
        .select()
        .from(periodicPlans)
        .where(eq(periodicPlans.ownerId, ownerId))
    ).length,
    3
  );
});

test("daily catch-up keeps one notice per date and repairs covered days in order across a year boundary", {
  skip,
}, async (t) => {
  const { db, ownerId, repo, sync } = await fixture(t);
  const first = "2027-01-01T01:00:00.000Z";
  const now = new Date(firstDue);
  assert.ok(await repo.save(daily, first));
  assert.equal(
    await repo.tick("daily", new Date(Date.parse(first) - 1), never, never),
    false
  );
  const days = ["2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03"];
  for (const day of days) {
    const window = (when: string) => {
      const range = previousDay(when);
      assert.equal(range.start, day);
      return range;
    };
    // biome-ignore lint/performance/noAwaitInLoops: each tick must use the cursor committed by the previous tick.
    assert.equal(await repo.tick("daily", now, window, never), true);
  }
  assert.equal(await repo.tick("daily", now, never, never), false);
  const notices = periodicInboxSchema.parse(await repo.inbox());
  assert.equal(notices.plans[0]?.nextDueAt, "2027-01-05T01:00:00.000Z");
  assert.equal(notices.unread, days.length);
  assert.equal(notices.items.length, days.length);
  for (const item of notices.items) {
    assert.equal(item.start, item.end);
    assert.deepEqual(item.body, {
      kind: "missing",
      months: [item.start.slice(0, 7)],
    });
  }
  const jan1 = notices.items.find((item) => item.start === "2027-01-01");
  assert.ok(jan1);
  await repo.read(ref(jan1), now);
  await db.insert(investmentProfiles).values({
    ownerId,
    revision: randomUUID(),
    profile: { criteria: "每日交易不超过1笔", horizon: "private-horizon" },
  });
  const delivered: string[] = [];
  const build: Builder = (input) => {
    delivered.push(input.start);
    assert.equal(input.start, input.end);
    assert.equal(input.months.length, 1);
    assert.equal(input.months[0]?.month, input.start.slice(0, 7));
    return {
      ...digest(input),
      habits: input.start === jan1.start ? deviations(input.start) : null,
    };
  };
  const repair = () => repo.tick("daily", now, never, build);
  const jan = await sync("2027-01-02");
  assert.equal(await repair(), true);
  assert.equal(await repair(), true);
  assert.equal(await repair(), false);
  assert.deepEqual(delivered, ["2027-01-01", "2027-01-02"]);
  assert.equal(await repo.read(ref(jan1), now), null);
  assert.equal(await repo.unread(), 3);
  const dec = await sync("2026-12-31");
  const latest = await sync("2027-01-03", jan.revision);
  assert.equal(await repair(), true);
  const workers = await Promise.all([repair(), repair(), repair()]);
  assert.equal(workers.filter(Boolean).length, 1);
  assert.deepEqual(delivered, [
    "2027-01-01",
    "2027-01-02",
    "2026-12-31",
    "2027-01-03",
  ]);
  const filled = periodicInboxSchema.parse(await repo.inbox());
  assert.deepEqual(filled.plans, notices.plans);
  assert.equal(filled.unread, 1);
  assert.deepEqual(
    filled.items.map((e) => e.id),
    notices.items.map((e) => e.id)
  );
  const revisions = new Map([
    ["2026-12-31", dec.revision],
    ["2027-01-01", jan.revision],
    ["2027-01-02", jan.revision],
    ["2027-01-03", latest.revision],
  ]);
  for (const item of filled.items) {
    const old = notices.items.find((e) => e.id === item.id);
    assert.equal(item.start, old?.start);
    assert.notEqual(item.revision, old?.revision);
    assert.ok(item.body.kind === "ready");
    assert.equal(
      item.body.report.sources[0]?.revision,
      revisions.get(item.start)
    );
    assert.equal(item.alert, item.id === jan1.id);
  }
  assert.equal(await repair(), false);
});

test("due windows take priority and repair skips older gaps until both books cover their dates", {
  skip,
}, async (t) => {
  const { db, ownerId, repo, sync } = await fixture(t);
  const first = new Date(firstDue);
  const second = new Date(week(firstDue).nextDueAt);
  const third = new Date(week(second.toISOString()).nextDueAt);
  const plan = await repo.save(weekly, firstDue);
  assert.ok(plan);
  assert.equal(await repo.tick("weekly", first, week, never), true);
  const [oldest] = (await repo.inbox()).items;
  assert.ok(oldest?.alert);
  assert.deepEqual(oldest.body, {
    kind: "missing",
    months: ["2026-12", "2027-01"],
  });
  const seen = await repo.read(ref(oldest), first);
  assert.equal(seen?.readAt, first.toISOString());
  assert.deepEqual(await repo.read(ref(oldest), second), seen);
  assert.equal(await repo.unread(), 0);
  const partial = await sync("2026-12-30");
  assert.equal(await repo.tick("weekly", second, week, never), true);
  const [gap] = (await repo.inbox()).items;
  assert.ok(gap?.alert);
  assert.deepEqual(gap.body, { kind: "missing", months: ["2027-01"] });
  const jan = await sync("2027-01-17");
  assert.equal(await repo.tick("weekly", third, week, digest), true);
  const [latest, waiting] = (await repo.inbox()).items;
  assert.equal(latest?.start, "2027-01-11");
  assert.equal(latest?.alert, false);
  assert.deepEqual(waiting, gap);
  assert.equal(await repo.tick("weekly", third, never, digest), true);
  const repaired = (await repo.inbox()).items.find((e) => e.id === gap.id);
  assert.equal(repaired?.body.kind, "ready");
  assert.notEqual(repaired?.revision, gap.revision);
  assert.equal(repaired?.alert, false);
  assert.equal(await repo.unread(), 0);
  assert.equal(await repo.tick("weekly", third, never, never), true);
  const narrowed = (await repo.inbox()).items.at(-1);
  assert.ok(narrowed?.alert && narrowed.id === oldest.id);
  assert.notEqual(narrowed.revision, oldest.revision);
  assert.deepEqual(narrowed.body, { kind: "missing", months: ["2026-12"] });
  assert.equal(narrowed.readAt, seen?.readAt);
  assert.deepEqual(await repo.read(ref(narrowed), third), narrowed);
  assert.equal(await repo.unread(), 0);
  assert.equal(await repo.tick("weekly", third, never, never), false);
  const paused = await repo.save(
    { ...weekly, enabled: false, expectedRevision: plan.revision },
    firstDue
  );
  assert.ok(paused && paused.nextDueAt === null);
  const dec = await sync("2026-12-31", partial.revision);
  assert.equal(await repo.tick("weekly", third, never, never), false);
  const profile = {
    profile: { criteria: "每日交易不超过1笔", horizon: "private-horizon" },
    ownerId,
    revision: randomUUID(),
  };
  await db.insert(investmentProfiles).values(profile);
  const resumed = await repo.save(
    { ...weekly, expectedRevision: paused.revision },
    third.toISOString()
  );
  assert.equal(resumed?.nextDueAt, third.toISOString());
  assert.equal(await repo.tick("weekly", third, week, never), true);
  const build: Builder = (input) => {
    assert.deepEqual(input.months, [dec, jan]);
    assert.deepEqual(input.profile, {
      profile: profile.profile,
      revision: profile.revision,
    });
    return { ...digest(input), habits: deviations(input.start) };
  };
  const twins = await Promise.all([
    repo.tick("weekly", third, never, build),
    repo.tick("weekly", third, never, build),
  ]);
  assert.equal(twins.filter(Boolean).length, 1);
  const inbox = await repo.inbox();
  assert.ok(!JSON.stringify(inbox).includes("private-"));
  assert.equal(inbox.items.length, 3);
  const ready = inbox.items.at(-1);
  assert.ok(ready?.alert && ready.body.kind === "ready");
  assert.equal(ready.id, oldest.id);
  assert.equal(ready.createdAt, oldest.createdAt);
  assert.equal(ready.updatedAt, third.toISOString());
  assert.equal(ready.readAt, null);
  assert.equal(inbox.unread, 1);
  assert.equal(await repo.read(ref(oldest), third), null);
  assert.equal(await repo.read(ref(narrowed), third), null);
  assert.equal(await repo.unread(), 1);
  assert.equal(
    (await repo.read(ref(ready), third))?.readAt,
    third.toISOString()
  );
  assert.equal(await repo.unread(), 0);
  assert.equal(await repo.tick("weekly", third, never, never), false);
  assert.deepEqual((await repo.inbox()).items[0], latest);
});

test("aborted publications and mismatched revisions do not advance the cursor", {
  skip,
}, async (t) => {
  const { db, ownerId, repo, sync } = await fixture(t);
  const now = new Date(firstDue);
  await sync("2026-12-31");
  await sync("2027-01-03");
  const plan = await repo.save(weekly, firstDue);
  assert.ok(plan);
  const failure = new Error("test interruption");
  // Stop after both SQL writes but before the enclosing transaction commits.
  await assert.rejects(
    db.transaction(async (tx) => {
      const worker = periodicRepository(tx, ownerId);
      assert.equal(await worker.tick("weekly", now, week, digest), true);
      const [published] = await tx
        .select()
        .from(periodicEditions)
        .where(eq(periodicEditions.ownerId, ownerId));
      assert.equal(published?.body.kind, "ready");
      const [advanced] = await tx
        .select()
        .from(periodicPlans)
        .where(eq(periodicPlans.ownerId, ownerId));
      assert.equal(
        advanced?.nextDueAt?.toISOString(),
        week(firstDue).nextDueAt
      );
      throw failure;
    }),
    failure
  );
  await assert.rejects(
    repo.tick("weekly", now, week, () => {
      throw failure;
    }),
    failure
  );
  await assert.rejects(
    repo.tick("weekly", now, week, (input) => ({
      ...digest(input),
      profileRevision: randomUUID(),
    })),
    { message: "Periodic report does not match the source revisions" }
  );
  await assert.rejects(
    repo.tick("weekly", now, week, (input) => ({
      ...digest(input),
      sources: [],
    }))
  );
  await assert.rejects(
    repo.tick(
      "weekly",
      now,
      () => ({ ...week(firstDue), nextDueAt: firstDue }),
      never
    ),
    RangeError
  );
  assert.deepEqual(await repo.inbox(), {
    plans: [plan],
    unread: 0,
    items: [],
    before: null,
  });
  assert.equal(await repo.tick("weekly", now, week, digest), true);
  assert.equal((await repo.inbox()).items.length, 1);
});

test("inbox pagination uses a stable tie-breaker, isolated owners and global unread counts", {
  skip,
}, async (t) => {
  const { repo } = await fixture(t);
  const other = (await fixture(t)).repo;
  await other.save(weekly, firstDue);
  await other.tick("weekly", new Date(firstDue), week, never);
  const [foreign] = (await other.inbox()).items;
  assert.ok(foreign);
  const now = new Date("2027-03-08T01:00:00Z");
  await repo.save(weekly, firstDue);
  for (let i = 0; i < 10; i += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: each period starts at the prior committed cursor.
    assert.equal(await repo.tick("weekly", now, week, never), true);
  }
  assert.equal(await repo.tick("weekly", now, never, never), false);
  const first = periodicInboxSchema.parse(await repo.inbox());
  assert.equal(first.items.length, 8);
  assert.ok(first.before);
  assert.equal(await repo.read(ref(foreign), now), null);
  assert.deepEqual((await repo.inbox(foreign.id)).items, []);
  assert.equal((await repo.inbox(randomUUID())).before, null);
  const last = periodicInboxSchema.parse(await repo.inbox(first.before));
  assert.equal(last.items.length, 2);
  assert.equal(last.before, null);
  assert.equal(last.unread, 10);
  const ids = [...first.items, ...last.items].map((edition) => edition.id);
  assert.deepEqual(ids, [...new Set(ids)].sort().reverse());
  const [item] = last.items;
  assert.ok(item);
  await repo.read(ref(item), now);
  assert.equal((await repo.inbox()).unread, 9);
  assert.equal(await other.unread(), 1);
});
