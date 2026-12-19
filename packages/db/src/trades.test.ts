import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { parseTradeCsv, tradeCsvHeader } from "@milo/contracts";
import { eq } from "drizzle-orm";
import {
  createDatabase,
  TradeJournalConflict,
  tradeRepository,
} from "./index.js";
import { tradeJournals } from "./schema.js";
import { migrateTestDatabase } from "./test-migrations.js";

const connectionString = process.env.MILO_TEST_DATABASE_URL;

test("clearing a PostgreSQL journal invalidates previous import requests", {
  skip: connectionString
    ? false
    : "Set MILO_TEST_DATABASE_URL to a test database.",
}, async (t) => {
  assert.ok(connectionString);
  const database = createDatabase({ connectionString });
  const owner = randomUUID();
  const repo = tradeRepository(database.db, owner);
  t.after(async () => {
    try {
      await database.db
        .delete(tradeJournals)
        .where(eq(tradeJournals.ownerId, owner));
    } finally {
      await database.close();
    }
  });
  await migrateTestDatabase(database);
  const entries = parseTradeCsv(
    [
      tradeCsvHeader.join(","),
      "T1,2026-06-01,private,TSM,台积电,USD,买入,1,223.01,0.03,",
    ].join("\n")
  );
  assert.deepEqual(await repo.read(), {
    revision: null,
    importedAt: null,
    entries: [],
  });
  const first = await repo.replace(null, entries);
  assert.ok(first.revision);
  assert.deepEqual(await repo.replace(null, entries), first);
  await assert.rejects(repo.replace(first.revision, []), RangeError);
  assert.deepEqual(await repo.read(), first);

  const cleared = await repo.clear(first.revision);
  assert.ok(cleared.revision && cleared.revision !== first.revision);
  assert.equal(cleared.importedAt, null);
  assert.deepEqual(cleared.entries, []);
  await assert.rejects(repo.replace(null, entries), TradeJournalConflict);
  await assert.rejects(
    repo.replace(first.revision, entries),
    TradeJournalConflict
  );
  assert.deepEqual(await repo.read(), cleared);

  const next = await repo.replace(cleared.revision, entries);
  assert.notEqual(next.revision, cleared.revision);
  await assert.rejects(repo.clear(first.revision), TradeJournalConflict);
  assert.deepEqual(await repo.read(), next);
  const results = await Promise.allSettled(
    ["one", "two"].map((note) =>
      repo.replace(
        next.revision,
        entries.map((entry) => ({ ...entry, note }))
      )
    )
  );
  assert.equal(results.filter((row) => row.status === "fulfilled").length, 1);
  assert.ok(
    results.some(
      (row) =>
        row.status === "rejected" && row.reason instanceof TradeJournalConflict
    )
  );
});
