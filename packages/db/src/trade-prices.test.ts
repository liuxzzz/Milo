import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { parseTradePrices, tradePriceHeader } from "@milo/contracts";
import { inArray } from "drizzle-orm";
import { createDatabase, tradePriceRepository } from "./index.js";
import { tradePriceBooks } from "./schema.js";
import { migrateTestDatabase } from "./test-migrations.js";

const connectionString = process.env.MILO_TEST_DATABASE_URL;

test("an owner can replace or clear prices only once per revision", {
  skip: connectionString
    ? false
    : "Set MILO_TEST_DATABASE_URL to a test database.",
}, async (t) => {
  assert.ok(connectionString);
  const database = createDatabase({ connectionString });
  const { db } = database;
  const owner = randomUUID();
  const other = randomUUID();
  t.after(async () => {
    try {
      await db
        .delete(tradePriceBooks)
        .where(inArray(tradePriceBooks.ownerId, [owner, other]));
    } finally {
      await database.close();
    }
  });
  await migrateTestDatabase(database);
  const repo = tradePriceRepository(db, owner);
  const second = tradePriceRepository(db, other);
  assert.throws(() => tradePriceRepository(db, "  "));
  const empty = { revision: null, importedAt: null, rows: [] };
  assert.deepEqual(await repo.read(), empty);
  const rows = parseTradePrices(
    [
      tradePriceHeader.join(","),
      "2026-01-07,SZ,000001,CNY,2026-01-05,5.00,2026-01-06,6,前复权,样本",
    ].join("\n")
  );
  const writes = await Promise.all([
    repo.replace(null, rows),
    repo.replace(null, rows),
  ]);
  assert.equal(writes.filter(Boolean).length, 1);
  const first = await repo.read();
  assert.ok(first.revision);
  assert.deepEqual(first.rows, rows);
  assert.equal(await second.replace(first.revision, rows), null);
  assert.deepEqual(await second.read(), empty);
  await assert.rejects(repo.replace(first.revision, [...rows, ...rows]));
  assert.deepEqual(await repo.read(), first);
  const clears = await Promise.all([
    repo.replace(first.revision, []),
    repo.replace(first.revision, []),
  ]);
  assert.equal(clears.filter(Boolean).length, 1);
  const cleared = await repo.read();
  assert.deepEqual(cleared.rows, []);
  assert.ok(cleared.revision && cleared.revision !== first.revision);
  assert.equal(await repo.replace(null, rows), null);
  assert.equal(await repo.replace(first.revision, rows), null);
  assert.ok(await repo.replace(cleared.revision, rows));
});
