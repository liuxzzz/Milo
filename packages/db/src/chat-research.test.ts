import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import test from "node:test";
import { inArray } from "drizzle-orm";
import {
  createDatabase,
  IssuerThesisConflictError,
  prepareResearchDraft,
  researchHistory,
  resolveResearchDraft,
} from "./index.js";
import { chatResearchDrafts, issuerThesisRevisions } from "./schema.js";
import { migrateTestDatabase } from "./test-migrations.js";

const connectionString = process.env.MILO_TEST_DATABASE_URL;
test("confirmed research notes survive concurrent confirmation, cancellation and stale drafts", {
  skip: !connectionString,
}, async (t) => {
  assert.ok(connectionString);
  const db = createDatabase({ connectionString });
  const issuer = {
    source: "sec" as const,
    issuerId: String(randomInt(100_000_000, 999_999_999)).padStart(10, "0"),
  };
  const ids = [randomUUID(), randomUUID(), randomUUID()] as const;
  t.after(async () => {
    try {
      await db.db
        .delete(chatResearchDrafts)
        .where(inArray(chatResearchDrafts.id, [...ids]));
      await db.db
        .delete(issuerThesisRevisions)
        .where(inArray(issuerThesisRevisions.id, [...ids]));
    } finally {
      await db.close();
    }
  });
  await migrateTestDatabase(db);
  const propose = (id: string, rationale: string) =>
    prepareResearchDraft(db.db, { id, rationale, issuer });
  await Promise.all([
    propose(ids[0], "现金流改善"),
    propose(ids[1], "收入下降"),
    propose(ids[2], "关注现金余额"),
  ]);
  assert.deepEqual((await researchHistory(db.db, issuer)).entries, []);
  const applied = await Promise.all([
    resolveResearchDraft(db.db, ids[0], true),
    resolveResearchDraft(db.db, ids[0], true),
  ]);
  assert.ok(applied.every((row) => row?.status === "saved"));
  await assert.rejects(
    resolveResearchDraft(db.db, ids[1], true),
    IssuerThesisConflictError
  );
  assert.equal(
    (await resolveResearchDraft(db.db, ids[2], false))?.status,
    "cancelled"
  );
  assert.equal(
    (await resolveResearchDraft(db.db, ids[2], true))?.status,
    "cancelled"
  );
  const page = await researchHistory(db.db, issuer);
  assert.deepEqual(
    page.entries.map((r) => [r.revision, r.rationale, r.evidence]),
    [[1, "现金流改善", null]]
  );
});
