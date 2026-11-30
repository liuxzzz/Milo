import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  issuerKeySchema,
  issuerThesisDirectoryCursorSchema,
  issuerThesisDirectorySchema,
  saveIssuerThesisSchema,
} from "@milo/contracts";
import { inArray, sql } from "drizzle-orm";
import {
  createDatabase,
  IssuerThesisConflictError,
  listIssuerThesisHistory,
  listThesisIssuers,
  readIssuerThesis,
  readIssuerThesisIdForPublication,
  saveIssuerThesis,
} from "./index.js";
import { issuerThesisRevisions } from "./schema.js";
import { migrateTestDatabase } from "./test-migrations.js";

test("issuer keys and thesis edits validate the issuer, length and expected version", () => {
  assert.deepEqual(
    issuerKeySchema.parse({ source: "sec", issuerId: "320193" }),
    { source: "sec", issuerId: "0000320193" }
  );
  assert.ok(
    issuerKeySchema.safeParse({ source: "smic", issuerId: "688981" }).success
  );
  for (const [source, issuerId] of [
    ["smic", "00981"],
    ["sec", "0"],
    ["sec", "AAPL"],
    ["sec", "12345678901"],
  ]) {
    assert.equal(
      issuerKeySchema.safeParse({ source, issuerId }).success,
      false
    );
  }
  const valid = {
    requestId: randomUUID(),
    expectedRevision: 0,
    rationale: "  依据  ",
    reviewQuestion: " ",
  };
  assert.deepEqual(saveIssuerThesisSchema.parse(valid), {
    ...valid,
    rationale: "依据",
    reviewQuestion: "",
  });
  for (const changes of [
    { rationale: " " },
    { rationale: "a".repeat(2001) },
    { reviewQuestion: "q".repeat(1001) },
    { rationale: "n\u0000" },
    { expectedRevision: -1 },
    { expectedRevision: 1.5 },
    { requestId: "no-id" },
  ]) {
    assert.equal(
      saveIssuerThesisSchema.safeParse({ ...valid, ...changes }).success,
      false
    );
  }
});

test("directory cursors require normalized issuer keys and directory rows contain only revision metadata", () => {
  const company = { source: "sec", issuerId: "0000320193" };
  assert.deepEqual(
    issuerThesisDirectoryCursorSchema.parse("sec:0000320193"),
    company
  );
  assert.deepEqual(issuerThesisDirectoryCursorSchema.parse("smic:688981"), {
    source: "smic",
    issuerId: "688981",
  });
  for (const invalid of [
    "sec:320193",
    "sec:0000000000",
    "sec:0000320193:extra",
    "smic:00981",
    "unknown:123",
    "",
  ]) {
    assert.equal(
      issuerThesisDirectoryCursorSchema.safeParse(invalid).success,
      false
    );
  }
  const metadata = {
    ...company,
    revision: 2,
    createdAt: new Date().toISOString(),
  };
  assert.ok(
    issuerThesisDirectorySchema.safeParse({
      entries: [metadata],
      nextCursor: null,
    }).success
  );
  assert.equal(
    issuerThesisDirectorySchema.safeParse({
      entries: [{ ...metadata, rationale: "private" }],
      nextCursor: null,
    }).success,
    false
  );
});

const connectionString = process.env.MILO_TEST_DATABASE_URL;
test("issuer theses have independent append-only histories in PostgreSQL", {
  skip: connectionString
    ? false
    : "Set MILO_TEST_DATABASE_URL to an isolated database.",
}, async (t) => {
  assert.ok(connectionString);
  const database = createDatabase({ connectionString });
  const { db } = database;
  const ids: string[] = [];
  const newKey = () => ({
    source: "sec" as const,
    issuerId: String(randomInt(10_000_000, 999_999_999)),
  });
  function draft(expectedRevision: number, rationale: string) {
    const requestId = randomUUID();
    ids.push(requestId);
    return { requestId, expectedRevision, rationale, reviewQuestion: "" };
  }
  t.after(async () => {
    try {
      if (ids.length) {
        await db
          .delete(issuerThesisRevisions)
          .where(inArray(issuerThesisRevisions.id, ids));
      }
    } finally {
      await database.close();
    }
  });
  await migrateTestDatabase(database);
  await t.test(
    "independent first save, stale editors, identical retries and cross-issuer ID misuse",
    async () => {
      const key = newKey();
      assert.equal(await readIssuerThesis(db, key), null);
      assert.deepEqual(await listIssuerThesisHistory(db, key), {
        entries: [],
        nextCursor: null,
      });
      const first = {
        ...draft(0, "原始投资理由"),
        reviewQuestion: "下季毛利率还会变高吗？",
      };
      const [saved, duplicate] = await Promise.all([
        saveIssuerThesis(db, key, first),
        saveIssuerThesis(db, key, first),
      ]);
      assert.deepEqual(duplicate, saved);
      assert.equal(saved.revision, 1);
      assert.equal(saved.id, first.requestId);
      assert.equal(saved.issuerId, key.issuerId.padStart(10, "0"));
      const attempts = await Promise.allSettled([
        saveIssuerThesis(db, key, draft(1, "判断 A")),
        saveIssuerThesis(db, key, draft(1, "判断 B")),
      ]);
      const rejected = attempts.filter((item) => item.status === "rejected");
      assert.equal(rejected.length, 1);
      assert.ok(rejected[0]?.reason instanceof IssuerThesisConflictError);
      assert.equal((await readIssuerThesis(db, key))?.revision, 2);
      assert.deepEqual(await saveIssuerThesis(db, key, first), saved);
      await assert.rejects(
        saveIssuerThesis(db, key, { ...first, expectedRevision: 1 }),
        IssuerThesisConflictError
      );
      await assert.rejects(
        saveIssuerThesis(db, key, { ...first, rationale: "Changed body" }),
        IssuerThesisConflictError
      );
      await assert.rejects(
        saveIssuerThesis(db, key, {
          ...first,
          reviewQuestion: "Changed question",
        }),
        IssuerThesisConflictError
      );
      const other = newKey();
      await assert.rejects(
        saveIssuerThesis(db, other, first),
        IssuerThesisConflictError
      );
      assert.equal(await readIssuerThesis(db, other), null);
      assert.deepEqual(
        (await listIssuerThesisHistory(db, key)).entries.at(-1),
        saved
      );
    }
  );
  await t.test(
    "a concurrent request ID claimed across two issuers publishes only one revision",
    async () => {
      const payload = draft(0, "Shared id");
      const result = await Promise.allSettled([
        saveIssuerThesis(db, newKey(), payload),
        saveIssuerThesis(db, newKey(), payload),
      ]);
      assert.equal(
        result.filter((row) => row.status === "fulfilled").length,
        1
      );
      assert.ok(
        result.some(
          (row) =>
            row.status === "rejected" &&
            row.reason instanceof IssuerThesisConflictError
        )
      );
    }
  );
  await t.test(
    "history stays on the same issuer and keeps a stable cursor as new versions arrive",
    async () => {
      const key = newKey();
      for (let version = 0; version < 21; version += 1) {
        // biome-ignore lint/performance/noAwaitInLoops: Each edit must confirm the previous committed revision.
        await saveIssuerThesis(
          db,
          key,
          draft(version, `Version ${version + 1}`)
        );
      }
      const first = await listIssuerThesisHistory(db, key);
      assert.equal(first.entries.length, 20);
      assert.equal(first.entries[0]?.revision, 21);
      assert.equal(first.nextCursor, 2);
      await saveIssuerThesis(db, key, draft(21, "Newer than either page"));
      const last = await listIssuerThesisHistory(db, key, first.nextCursor);
      assert.deepEqual(
        last.entries.map((row) => row.revision),
        [1]
      );
      assert.equal(last.nextCursor, null);
      await assert.rejects(listIssuerThesisHistory(db, key, 0), RangeError);
    }
  );
  await t.test(
    "the issuer directory surfaces custom CIKs once and pages by company even after edits",
    async () => {
      const base = randomInt(7_000_000_000, 7_100_000_000);
      const keyAt = (n: number) => ({
        source: "sec" as const,
        issuerId: String(base + n),
      });
      const keys = Array.from({ length: 22 }, (_, n) => keyAt(n));
      await Promise.all(
        keys.map((key) =>
          saveIssuerThesis(db, key, draft(0, "Private company rationale"))
        )
      );
      const updated = await saveIssuerThesis(db, keyAt(0), {
        ...draft(1, "Not for the directory"),
        reviewQuestion: "Private review question",
      });
      const fromStart = await listThesisIssuers(db);
      assert.ok(
        fromStart.entries.some((item) => item.issuerId === updated.issuerId)
      );
      const first = await listThesisIssuers(db, keyAt(-1));
      assert.deepEqual(
        first.entries.map(({ issuerId }) => issuerId),
        keys.slice(0, 20).map((key) => key.issuerId)
      );
      assert.deepEqual(first.entries[0], {
        ...keyAt(0),
        revision: 2,
        createdAt: updated.createdAt,
      });
      assert.equal(first.nextCursor, `sec:${base + 19}`);
      const newest = await saveIssuerThesis(
        db,
        keyAt(20),
        draft(1, "Another private edit")
      );
      await saveIssuerThesis(
        db,
        keyAt(0),
        draft(2, "Changing page one cannot move its company")
      );
      const second = await listThesisIssuers(
        db,
        issuerThesisDirectoryCursorSchema.parse(first.nextCursor)
      );
      assert.deepEqual(
        second.entries.slice(0, 2).map(({ issuerId }) => issuerId),
        keys.slice(20).map((key) => key.issuerId)
      );
      assert.deepEqual(second.entries[0], {
        ...keyAt(20),
        revision: 2,
        createdAt: newest.createdAt,
      });
      assert.ok(
        !second.entries.some((row) => row.issuerId === keyAt(0).issuerId)
      );
      assert.deepEqual(
        await listThesisIssuers(db, { source: "smic", issuerId: "688981" }),
        { entries: [], nextCursor: null }
      );
    }
  );
  await t.test(
    "publication holds its issuer version stable even if the first edit races it",
    async () => {
      const key = newKey();
      const first = draft(0, "Saved concurrently with publication");
      let pending: ReturnType<typeof saveIssuerThesis> | undefined;
      try {
        await db.transaction(async (tx) => {
          assert.equal(await readIssuerThesisIdForPublication(tx, key), null);
          const pidResult = await tx.execute<{ pid: number }>(
            sql`select pg_backend_pid() as pid`
          );
          const pid = pidResult.rows[0]?.pid;
          assert.ok(pid);
          pending = saveIssuerThesis(db, key, first);
          const until = Date.now() + 5000;
          do {
            // biome-ignore lint/performance/noAwaitInLoops: Wait for PostgreSQL to confirm the writer is actually blocked.
            const probe = await database.pool.query<{ blocked: boolean }>(
              "select exists(select 1 from pg_stat_activity where $1::integer = any(pg_blocking_pids(pid))) as blocked",
              [pid]
            );
            if (probe.rows[0]?.blocked) {
              assert.equal(await readIssuerThesis(tx, key), null);
              return;
            }
            await delay(10);
          } while (Date.now() < until);
          assert.fail("The concurrent edit did not wait for publication.");
        });
      } finally {
        await pending;
      }
      assert.equal((await readIssuerThesis(db, key))?.id, first.requestId);
    }
  );
});
