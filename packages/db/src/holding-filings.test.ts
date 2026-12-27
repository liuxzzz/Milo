import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import test from "node:test";
import {
  type HoldingFilingQuery,
  holdingFilingPageSize,
  type IssuerKey,
} from "@milo/contracts";
import { and, eq, TransactionRollbackError } from "drizzle-orm";
import { createDatabase, readHoldingFilings } from "./index.js";
import {
  filingDecisions,
  issuerThesisRevisions,
  ledgerImports,
  mandateFindings,
  mandates,
} from "./schema.js";
import { migrateTestDatabase } from "./test-migrations.js";

type Database = ReturnType<typeof createDatabase>["db"];
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
const connectionString = process.env.MILO_TEST_DATABASE_URL;
const importedAt = "2026-12-27T01:02:03.456Z";
const local = eq(ledgerImports.ownerId, "local");
const wrongPublication = /does not match its publication key/u;
const correctionTime = new Date("2026-10-04T01:00:00.456Z");
const originalTime = new Date("2026-10-03T01:00:00.123Z");

function mandate(
  issuer: IssuerKey,
  day: number,
  status: "active" | "paused" | "stopped"
) {
  return {
    ...issuer,
    id: randomUUID(),
    createdAt: new Date(Date.UTC(2026, 0, day)),
    cadence: "weekly" as const,
    question: `当前问题 ${day}`,
    status,
  };
}

function report(
  owner: ReturnType<typeof mandate>,
  filedOn: string,
  serial: number
) {
  const accession = `${owner.issuerId}-26-${String(serial).padStart(6, "0")}`;
  return {
    mandateId: owner.id,
    accession,
    filedOn,
    questionAtReview: "收录时的问题",
    evidence: {
      accession,
      filedOn,
      form: "10-Q",
      title: "Synthetic quarterly report",
      summary: `原文核对 ${serial}`,
      url: `https://www.sec.gov/Archives/edgar/data/${owner.issuerId}/${accession.replaceAll("-", "")}/index.htm`,
    },
  };
}

async function seed(
  tx: Transaction,
  issuer: IssuerKey,
  peer: IssuerKey,
  outside: IssuerKey
) {
  const reviewed = mandate(issuer, 4, "active");
  const pending = mandate(issuer, 3, "active");
  const paused = mandate(issuer, 2, "paused");
  const stopped = mandate(issuer, 1, "stopped");
  const other = mandate(peer, 5, "active");
  const unheld = mandate(outside, 6, "active");
  await tx
    .insert(mandates)
    .values([other, pending, stopped, reviewed, paused, unheld]);
  const original = {
    ...issuer,
    id: randomUUID(),
    revision: 1,
    rationale: "收录时的理由",
    reviewQuestion: "关注现金流",
  };
  await tx
    .insert(issuerThesisRevisions)
    .values([
      original,
      { ...original, id: randomUUID(), revision: 2, rationale: "修订后的理由" },
    ]);
  const older = {
    ...report(reviewed, "2026-07-01", 9),
    collectedAt: new Date("2026-10-05T01:00:00.000Z"),
  };
  const latest = {
    ...report(reviewed, "2026-10-02", 3),
    collectedAt: correctionTime,
  };
  const priorId = randomUUID();
  await tx
    .insert(mandateFindings)
    .values([
      older,
      { ...report(reviewed, latest.filedOn, 5), collectedAt: originalTime },
      { ...report(reviewed, latest.filedOn, 7), collectedAt: originalTime },
      { ...report(reviewed, latest.filedOn, 99), collectedAt: null },
      report(pending, latest.filedOn, 3),
      report(paused, "2026-10-03", 4),
      report(other, "2026-09-01", 1),
      report(unheld, "2026-12-01", 1),
    ]);
  // Explicit sequences keep the shared PostgreSQL sequence untouched on rollback.
  const decision = {
    mandateId: reviewed.id,
    accession: older.accession,
    id: priorId,
    assessment: "keep" as const,
    note: "上期判断",
    sequence: 1n,
  };
  await tx.insert(filingDecisions).values(decision);
  await tx.insert(mandateFindings).values({
    ...latest,
    priorDecisionId: priorId,
    thesisRevisionId: original.id,
    followUpSummary: "本期复查结果",
  });
  await tx.insert(filingDecisions).values([
    {
      ...decision,
      id: randomUUID(),
      accession: latest.accession,
      sequence: 3n,
      note: "最新判断",
    },
    {
      ...decision,
      id: randomUUID(),
      accession: latest.accession,
      sequence: 2n,
      note: "已修订的判断",
    },
  ]);
  return { reviewed, pending, paused, stopped, other, latest };
}

async function verifyArchive(
  tx: Transaction,
  query: HoldingFilingQuery,
  { reviewed, pending, stopped, latest }: Awaited<ReturnType<typeof seed>>
) {
  const archive = (number: number, offset = 0, page = 0) =>
    readHoldingFilings(tx, {
      ...query,
      offset: page,
      archive: { number, offset },
    });
  const directory = await readHoldingFilings(tx, query);
  assert.ok(directory?.detail);
  const base = { summaries: directory.summaries, head: reviewed.id };
  // The fourth mandate exists but has no filings yet.
  assert.deepEqual(await archive(4, 0, 3), base);
  // The archive must reach beyond the ten findings shown in the mandate list.
  const old = Array.from({ length: 11 }, (_, i) =>
    report(stopped, "2026-08-10", i + 1)
  );
  await tx.insert(mandateFindings).values(old);
  const next = await archive(4, 0, 3);
  assert.equal(next?.head, reviewed.id);
  assert.equal(next?.archive?.mandateId, stopped.id);
  assert.equal(next?.archive?.first, old.at(-1)?.accession);
  assert.equal(next?.detail, undefined);
  const last = await archive(4, 9, 3);
  assert.equal(last?.archive?.total, 11);
  assert.deepEqual(
    last?.archive?.entries.map((row) => row.finding.accession),
    [old[1]?.accession, old[0]?.accession]
  );
  for (const [number, offset, page] of [
    [0],
    [1.5],
    [-1],
    [4],
    [3, 0, 3],
    [5, 0, 3],
    [1, -3],
    [1, 1],
    [2, 0, 1],
  ] as const) {
    // biome-ignore lint/performance/noAwaitInLoops: every read uses a savepoint on the same PostgreSQL connection.
    assert.deepEqual(await archive(number, offset, page), base);
  }
  const header = {
    number: 1,
    mandateId: reviewed.id,
    question: reviewed.question,
    total: 5,
    first: latest.accession,
  };
  const first = await archive(1);
  assert.ok(first?.archive);
  assert.equal(first.detail, undefined);
  assert.deepEqual(first.summaries, base.summaries);
  const { entries, ...metadata } = first.archive;
  assert.deepEqual(metadata, { ...header, offset: 0 });
  assert.deepEqual(entries[0]?.finding, directory.detail.records[0]?.finding);
  assert.deepEqual(
    entries.map((row) => row.collectedAt),
    [
      correctionTime.toISOString(),
      originalTime.toISOString(),
      originalTime.toISOString(),
    ]
  );
  assert.deepEqual(
    entries.map((row) => row.finding.accession),
    [3, 7, 5].map((n) => report(reviewed, latest.filedOn, n).accession)
  );
  const second = await archive(1, holdingFilingPageSize);
  assert.ok(second?.archive);
  const { entries: older, ...continued } = second.archive;
  assert.deepEqual(continued, { ...header, offset: 3 });
  assert.equal(older.length, 2);
  const legacy = report(reviewed, latest.filedOn, 99);
  assert.equal(older[0]?.finding.accession, legacy.accession);
  assert.equal(older[0]?.collectedAt, null);
  assert.equal(older[1]?.finding.latestDecision?.note, "上期判断");
  assert.equal(older[1]?.finding.filedOn, "2026-07-01");
  assert.deepEqual(await archive(1, 6), {
    ...base,
    archive: { ...header, offset: 6, entries: [] },
  });
  const parallel = await archive(2);
  assert.equal(parallel?.archive?.mandateId, pending.id);
  assert.equal(parallel?.archive?.entries[0]?.finding.latestDecision, null);
  assert.equal(parallel?.archive?.total, 1);
  await tx
    .update(mandateFindings)
    .set({ evidence: { ...legacy.evidence, accession: latest.accession } })
    .where(
      and(
        eq(mandateFindings.mandateId, reviewed.id),
        eq(mandateFindings.accession, legacy.accession)
      )
    );
  // Loading one page must not hydrate or validate a different page.
  assert.deepEqual(await archive(1), first);
  await assert.rejects(archive(1, 3), wrongPublication);
}

async function verifyRecords(
  tx: Transaction,
  issuer: IssuerKey,
  peer: IssuerKey,
  outside: IssuerKey
) {
  const fixtures = await seed(tx, issuer, peer, outside);
  const { reviewed, pending, paused, stopped, other, latest } = fixtures;
  const query = { importedAt, issuers: [peer, issuer], offset: 0 };
  assert.deepEqual(await readHoldingFilings(tx, { ...query, issuers: [] }), {
    summaries: [],
  });
  const directory = await readHoldingFilings(tx, query);
  assert.deepEqual(directory, {
    summaries: [
      {
        issuer: peer,
        active: 1,
        paused: 0,
        stopped: 0,
        pending: 1,
        latestOn: "2026-09-01",
      },
      {
        issuer,
        active: 2,
        paused: 1,
        stopped: 1,
        pending: 1,
        latestOn: "2026-10-03",
      },
    ],
  });
  const first = await readHoldingFilings(tx, { ...query, selected: 2 });
  assert.equal(first?.head, reviewed.id);
  assert.equal(first?.detail?.total, 4);
  assert.equal(first?.detail?.thesis?.rationale, "修订后的理由");
  assert.deepEqual(
    first?.detail?.records.map((r) => r.id),
    [reviewed.id, pending.id, paused.id]
  );
  const [answered, open, inactive] = first?.detail?.records ?? [];
  assert.equal(answered?.question, reviewed.question);
  assert.equal(answered?.finding?.accession, latest.accession);
  assert.equal(answered?.finding?.questionAtReview, "收录时的问题");
  assert.equal(answered?.finding?.thesisAtReview?.rationale, "收录时的理由");
  assert.equal(answered?.finding?.priorDecision?.note, "上期判断");
  assert.equal(answered?.finding?.latestDecision?.note, "最新判断");
  assert.equal(answered?.finding?.followUpSummary, "本期复查结果");
  assert.equal(open?.finding?.accession, latest.accession);
  assert.equal(open?.finding?.latestDecision, null);
  assert.equal(open?.finding?.thesisAtReview, null);
  assert.equal(inactive?.finding?.filedOn, "2026-10-03");
  const next = await readHoldingFilings(tx, {
    ...query,
    selected: 2,
    offset: holdingFilingPageSize,
  });
  assert.equal(next?.head, reviewed.id);
  assert.deepEqual(
    next?.detail?.records.map((r) => [r.id, r.finding]),
    [[stopped.id, null]]
  );
  const separate = await readHoldingFilings(tx, { ...query, selected: 1 });
  assert.deepEqual(
    separate?.detail?.records.map((r) => r.id),
    [other.id]
  );
  assert.equal(separate?.detail?.thesis, null);
  await verifyArchive(tx, { ...query, selected: 2 }, fixtures);

  await tx
    .update(mandateFindings)
    .set({ evidence: { ...latest.evidence, filedOn: "2026-01-01" } })
    .where(
      and(
        eq(mandateFindings.mandateId, reviewed.id),
        eq(mandateFindings.accession, latest.accession)
      )
    );
  await assert.rejects(
    readHoldingFilings(tx, { ...query, selected: 2 }),
    wrongPublication
  );
  await assert.rejects(
    readHoldingFilings(tx, {
      ...query,
      selected: 2,
      archive: { number: 1, offset: 0 },
    }),
    wrongPublication
  );
}

test("holding filings require the current local THS snapshot and isolate each issuer, mandate, report and decision", {
  skip: !connectionString,
}, async (t) => {
  assert.ok(connectionString);
  const database = createDatabase({ connectionString });
  t.after(() => database.close());
  await migrateTestDatabase(database);
  const base = randomInt(1_300_000_000, 1_400_000_000);
  const key = (n: number): IssuerKey => ({
    source: "sec",
    issuerId: String(base + n),
  });
  const query = { importedAt, issuers: [key(0)], offset: 0 };
  const stamp = new Date(importedAt);
  // The reader's nested transaction uses a savepoint, keeping all fixtures
  // invisible to concurrent tests and rolling back even after a failed check.
  await assert.rejects(
    database.db.transaction(
      async (tx) => {
        const existing = await tx.query.ledgerImports.findFirst({
          columns: { ownerId: true },
          where: local,
        });
        assert.equal(
          existing,
          undefined,
          "Use a test database with no local snapshot."
        );
        await tx
          .insert(ledgerImports)
          .values({ ownerId: randomUUID(), importedAt: stamp, source: "ths" });
        assert.equal(await readHoldingFilings(tx, query), null);
        await tx
          .insert(ledgerImports)
          .values({ ownerId: "local", importedAt: stamp, source: "csv" });
        assert.equal(await readHoldingFilings(tx, query), null);
        await tx.update(ledgerImports).set({ source: "ths" }).where(local);
        assert.equal(
          await readHoldingFilings(tx, {
            ...query,
            importedAt: "2026-12-27T01:02:03.455Z",
          }),
          null
        );
        const withoutMandates = await readHoldingFilings(tx, {
          ...query,
          selected: 1,
        });
        assert.deepEqual(withoutMandates?.detail, {
          records: [],
          thesis: null,
          offset: 0,
          total: 0,
        });
        await verifyRecords(tx, key(0), key(1), key(2));
        tx.rollback();
      },
      { isolationLevel: "repeatable read" }
    ),
    TransactionRollbackError
  );
  assert.equal(
    await database.db.query.ledgerImports.findFirst({
      columns: { ownerId: true },
      where: and(local, eq(ledgerImports.importedAt, stamp)),
    }),
    undefined
  );
  assert.equal(
    await database.db.query.mandates.findFirst({
      columns: { id: true },
      where: eq(mandates.issuerId, key(0).issuerId),
    }),
    undefined
  );
});
