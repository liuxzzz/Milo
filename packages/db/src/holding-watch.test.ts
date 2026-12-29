import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { holdingInboxSchema } from "@milo/contracts";
import { inArray } from "drizzle-orm";
import {
  createDatabase,
  createLedgerRepository,
  holdingWatchRepository,
  periodicRepository,
} from "./index.js";
import { holdingWatches, ledgerImports } from "./schema.js";
import { migrateTestDatabase } from "./test-migrations.js";

const connectionString = process.env.MILO_TEST_DATABASE_URL;
const skip = connectionString
  ? false
  : "Set MILO_TEST_DATABASE_URL to an isolated database.";
const enable = {
  expectedRevision: null,
  enabled: true,
  confirm: true,
} as const;
const never = () => assert.fail("unexpected holding comparison");
type Build = Parameters<ReturnType<typeof holdingWatchRepository>["tick"]>[0];
const date = (day: number) => new Date(Date.UTC(2026, 0, day, 10));
const text = (day: number) => date(day).toISOString();
const build: Build = ({ previous, current }) => {
  const before = previous.accounts[0]?.holdings[0]?.quantity;
  const after = current.accounts[0]?.holdings[0]?.quantity;
  assert.ok(before && after && current.importedAt && previous.importedAt);
  assert.equal(after, current.importedAt.slice(8, 10));
  assert.equal(before, previous.importedAt.slice(8, 10));
  return {
    check: {
      status: "compared",
      compared: 1,
      skipped: 0,
      changes: 1,
      crossings: 0,
      limit: "none",
    },
    crossings: [],
    changes: [
      {
        account: 1,
        name: "测试持仓",
        symbol: "X",
        currency: "CNY",
        from: previous.importedAt.slice(0, 10),
        to: current.importedAt.slice(0, 10),
        before: String(Number(before)),
        after: String(Number(after)),
      },
    ],
  };
};
async function setup(t: TestContext) {
  assert.ok(connectionString);
  const database = createDatabase({ connectionString });
  const { db } = database;
  const owner = randomUUID();
  const other = randomUUID();
  t.after(async () => {
    try {
      await db
        .delete(holdingWatches)
        .where(inArray(holdingWatches.ownerId, [owner, other]));
      await db
        .delete(ledgerImports)
        .where(inArray(ledgerImports.ownerId, [owner, other]));
    } finally {
      await database.close();
    }
  });
  await migrateTestDatabase(database);
  const ledger = createLedgerRepository(db);
  const watch = holdingWatchRepository(db, owner);
  const foreign = holdingWatchRepository(db, other);
  const reports = periodicRepository(db, owner);
  const put = (day: number) =>
    ledger.replaceAccounts(
      owner,
      [
        {
          externalId: "manual_id:private",
          name: "private",
          sourceAsOf: text(day).slice(0, 10),
          holdings: [
            {
              name: "测试持仓",
              symbol: "X",
              quantity: text(day).slice(8, 10),
              currency: "CNY",
              marketValue: "100",
            },
          ],
        },
      ],
      date(day)
    );
  return {
    watch,
    foreign,
    reports,
    put,
    ledger,
    owner,
    restart: () => holdingWatchRepository(db, owner),
  };
}
test("opt-in starts at the current snapshot, a failed comparison rolls back, reading and disabling are isolated", {
  skip,
}, async (t) => {
  const { owner, ledger, watch, foreign, put, reports, restart } =
    await setup(t);
  await put(1);
  await put(2);
  assert.equal(await watch.tick(never), false);
  const plans = await Promise.all([watch.save(enable), watch.save(enable)]);
  assert.equal(plans.filter(Boolean).length, 1);
  const plan = plans.find(Boolean);
  assert.ok(plan?.enabled);
  assert.equal(plan.through, text(2));
  assert.equal(await watch.tick(never), false);
  await put(3);
  const before = await ledger.recentSnapshots(owner, 5);
  await assert.rejects(watch.tick(never));
  const pending = await watch.inbox();
  assert.equal(pending.watch.through, text(2));
  assert.equal(pending.watch.pending, true);
  assert.deepEqual(pending.items, []);
  const jobs = await Promise.all([
    watch.tick(build),
    restart().tick(build),
    restart().tick(build),
  ]);
  assert.equal(jobs.filter(Boolean).length, 1);
  assert.equal(await restart().tick(never), false);
  assert.deepEqual(await ledger.recentSnapshots(owner, 5), before);
  const page = await watch.inbox();
  const [item] = page.items;
  assert.ok(item);
  assert.equal(item.previous, text(2));
  assert.equal(item.current, text(3));
  assert.equal(page.watch.unread, 1);
  assert.equal((await reports.inbox()).watch?.unread, 1);
  assert.equal(await reports.unread(), 1);
  assert.equal(await foreign.read(item.id, date(4)), null);
  assert.equal((await foreign.inbox()).watch.unread, 0);
  assert.equal(await watch.save({ ...enable, enabled: false }), null);
  const read = await watch.read(item.id, date(4));
  assert.equal(read?.readAt, text(4));
  assert.deepEqual(await watch.read(item.id, date(5)), read);
  assert.equal(await reports.unread(), 0);
  const off = await watch.save({
    ...enable,
    enabled: false,
    expectedRevision: plan.revision,
  });
  assert.ok(off && !off.enabled);
  await put(5);
  assert.equal(await restart().tick(never), false);
  const on = await watch.save({ ...enable, expectedRevision: off.revision });
  assert.equal(on?.through, text(5));
  assert.equal(await restart().tick(never), false);
  assert.deepEqual((await watch.inbox()).items, [read]);
});
test("offline imports drain oldest first, even without a baseline, and remain ordered through pagination", {
  skip,
}, async (t) => {
  const { watch, put, restart, reports } = await setup(t);
  assert.equal((await watch.save(enable))?.through, null);
  assert.equal(await watch.tick(never), false);
  const days = Array.from({ length: 9 }, (_, i) => i + 1);
  await days.reduce(async (pending, day) => {
    await pending;
    await put(day);
  }, Promise.resolve());
  assert.ok(await watch.tick(never));
  assert.equal((await watch.inbox()).watch.through, text(1));
  await days.slice(1).reduce(async (pending) => {
    await pending;
    assert.ok(await restart().tick(build));
  }, Promise.resolve());
  assert.equal(await watch.tick(never), false);
  const first = holdingInboxSchema.parse(await watch.inbox());
  assert.equal(first.items.length, 6);
  assert.ok(first.before);
  assert.equal(first.watch.unread, 8);
  const last = await watch.inbox(first.before);
  assert.equal(last.before, null);
  const all = [...first.items, ...last.items];
  assert.deepEqual(
    all.map((item) => item.current),
    days.slice(1).reverse().map(text)
  );
  assert.deepEqual(
    all.map((item) => item.previous),
    days.slice(0, -1).reverse().map(text)
  );
  assert.equal((await reports.inbox()).unread, 8);
  assert.deepEqual((await watch.inbox(randomUUID())).items, []);
});
