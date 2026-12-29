import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import type { HistoryPlan, ThsMonth } from "@milo/contracts";
import { eq } from "drizzle-orm";
import {
  createDatabase,
  createThsHistoryRepository,
  historySyncRepository,
} from "./index.js";
import { historySyncs, thsMonthHistory, thsMonths } from "./schema.js";
import { migrateTestDatabase } from "./test-migrations.js";

const connectionString = process.env.MILO_TEST_DATABASE_URL;
const skip = connectionString
  ? false
  : "Set MILO_TEST_DATABASE_URL to an isolated database.";
const month = "2026-02";
const jan = "2026-01";
const time = (seconds = 0) => new Date(Date.UTC(2026, 2, 1, 4, 0, seconds));
const target = { month, through: "2026-02-28", stored: null };
const plan: HistoryPlan = { first: month, last: month, entries: [target] };
const start = { confirm: true, expectedId: null, plan } as const;
function sample(through = target.through, profit = "0"): ThsMonth {
  return {
    month: through.slice(0, 7),
    through,
    accounts: [
      {
        kind: "stock",
        name: "私人样例",
        externalId: "manual_id:test",
        currency: "CNY",
        sourceAsOf: null,
        transactions: [],
        cleared: [],
        daily: [],
        cash: null,
        profit,
      },
    ],
  };
}
async function setup(t: TestContext) {
  assert.ok(connectionString);
  const client = createDatabase({ connectionString });
  const owner = randomUUID();
  const { db } = client;
  t.after(async () => {
    try {
      await db.delete(historySyncs).where(eq(historySyncs.ownerId, owner));
      await db.delete(thsMonths).where(eq(thsMonths.ownerId, owner));
    } finally {
      await client.close();
    }
  });
  await migrateTestDatabase(client);
  const history = createThsHistoryRepository(db);
  return {
    queue: historySyncRepository(db, owner),
    other: historySyncRepository(db, randomUUID()),
    restart: () => historySyncRepository(db, owner),
    read: (key = month) => history.read(owner, key),
    put: (data: ThsMonth) => history.save(owner, data, time(-3), null),
    archives: () =>
      db
        .select()
        .from(thsMonthHistory)
        .where(eq(thsMonthHistory.ownerId, owner)),
  };
}
test("concurrent confirmations serialize and the exact step commits together with its month and archive", {
  skip,
}, async (t) => {
  const { queue, other, put, archives, read } = await setup(t);
  const old = await put(sample("2026-02-11"));
  assert.equal(await queue.start(start, time()), null);
  const stored = { through: old.through, revision: old.revision };
  const two = {
    ...start,
    plan: {
      first: jan,
      last: month,
      entries: [
        { month: jan, through: "2026-01-31", stored: null },
        { ...target, stored },
      ],
    },
  };
  const claims = await Promise.all([
    queue.start(two, time()),
    queue.start(two, time()),
  ]);
  assert.equal(claims.filter(Boolean).length, 1);
  const job = claims.find(Boolean);
  assert.ok(job);
  assert.equal(await other.claim(job.id, time()), null);
  assert.equal(await other.stop(job.id), null);
  assert.equal(await queue.ready(time()), job.id);
  const attempts = await Promise.all([
    queue.claim(job.id, time()),
    queue.claim(job.id, time()),
  ]);
  assert.equal(attempts.filter(Boolean).length, 1);
  const first = attempts.find(Boolean);
  assert.ok(first);
  assert.equal(first.entry.month, jan);
  await assert.rejects(
    queue.finish(
      first,
      { data: { ...sample(first.entry.through), accounts: [] } },
      time(1)
    )
  );
  assert.equal((await queue.read())?.completed, 0);
  assert.equal(await read(jan), null);
  const one = await queue.finish(
    first,
    { data: sample(first.entry.through) },
    time(2)
  );
  assert.equal(one?.status, "waiting");
  assert.equal(one?.completed, 1);
  assert.equal(
    await queue.finish(first, { data: sample(first.entry.through) }, time(3)),
    null
  );
  assert.equal(await queue.claim(job.id, time(41)), null);
  const second = await queue.claim(job.id, time(42));
  assert.ok(second);
  assert.equal(second.entry.stored?.revision, old.revision);
  const done = await queue.finish(second, { data: sample() }, time(43));
  assert.equal(done?.status, "completed");
  assert.equal(done?.completed, 2);
  assert.equal(await queue.stop(job.id), null);
  assert.equal((await read())?.through, target.through);
  assert.equal((await read(jan))?.through, first.entry.through);
  assert.equal((await archives())[0]?.revision, old.revision);
  assert.equal(await queue.ready(time(400)), null);
});
test("stop wins over an in-flight read, an expired lease only retries once and stale claims cannot publish", {
  skip,
}, async (t) => {
  const { queue, read, restart } = await setup(t);
  const job = await queue.start(start, time());
  assert.ok(job);
  const first = await queue.claim(job.id, time());
  assert.ok(first);
  assert.equal((await queue.stop(job.id))?.status, "stopped");
  assert.equal(await queue.finish(first, { data: sample() }, time(1)), null);
  assert.equal(await queue.start(start, time(2)), null);
  const next = await queue.start({ ...start, expectedId: job.id }, time(2));
  assert.ok(next);
  assert.equal(await queue.stop(job.id), null);
  assert.equal(await queue.ready(time(179)), null);
  const a = await restart().claim(next.id, time(180));
  assert.ok(a);
  assert.equal(await restart().claim(next.id, time(359)), null);
  const b = await restart().claim(next.id, time(360));
  assert.ok(b);
  assert.notEqual(a.attempt, b.attempt);
  assert.equal(await queue.finish(a, { data: sample() }, time(361)), null);
  assert.equal(await queue.finish(b, { data: sample() }, time(540)), null);
  assert.equal(await queue.claim(next.id, time(541)), null);
  assert.equal((await queue.read())?.failure, "interrupted");
  assert.equal(await read(), null);
});
test("manual edits before and during a read, wrong coverage and rate limits cannot overwrite a month", {
  skip,
}, async (t) => {
  const { queue, read, put } = await setup(t);
  let previous: string | null = null;
  const begin = async (startTime: number) => {
    const job = await queue.start(
      { ...start, expectedId: previous },
      time(startTime)
    );
    assert.ok(job);
    previous = job.id;
    const work = await queue.claim(job.id, time(startTime));
    assert.ok(work);
    return work;
  };
  const first = await begin(0);
  assert.equal(
    (await queue.finish(first, { data: sample("2026-02-23") }, time(1)))
      ?.failure,
    "period_mismatch"
  );
  const second = await begin(45);
  assert.equal(
    (await queue.finish(second, { failure: "rate_limited" }, time(47)))
      ?.failure,
    "rate_limited"
  );
  assert.equal(await queue.ready(time(100)), null);
  assert.equal(await read(), null);
  const third = await begin(100);
  const live = await put(sample("2026-02-21", "7"));
  const failure = await queue.finish(third, { data: sample() }, time(102));
  assert.equal(failure?.failure, "changed");
  assert.deepEqual(await read(), live);
  const confirmed = await queue.start(
    {
      ...start,
      expectedId: third.id,
      plan: {
        first: jan,
        last: jan,
        entries: [{ month: jan, through: "2026-01-31", stored: null }],
      },
    },
    time(160)
  );
  assert.ok(confirmed);
  await put(sample("2026-01-31"));
  assert.equal(await queue.claim(confirmed.id, time(160)), null);
  assert.equal((await queue.read())?.failure, "changed");
});
