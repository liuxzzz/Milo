import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  createMandateSchema,
  enabledMandateSources,
  type FilingEvidence,
  mandateSchema,
  type StoredFilingEvidence,
  storedFilingEvidenceSchema,
} from "@milo/contracts";
import { eq } from "drizzle-orm";
import {
  createDatabase,
  createMandateRepository,
  listFilingDecisions,
  MandateConflictError,
  readInvestmentProfile,
  recordFilingDecision,
  saveInvestmentProfile,
} from "./index.js";
import { investmentProfiles, mandates } from "./schema.js";
import { migrateTestDatabase } from "./test-migrations.js";

const connectionString = process.env.MILO_TEST_DATABASE_URL;
test("mandate persistence, work claims and publication on PostgreSQL", {
  skip: connectionString
    ? false
    : "Set MILO_TEST_DATABASE_URL to an isolated database.",
}, async (t) => {
  assert.ok(connectionString);
  const database = createDatabase({ connectionString });
  const id = randomUUID();
  let profileRevision: string | null = null;
  t.after(async () => {
    try {
      if (profileRevision) {
        await database.db
          .delete(investmentProfiles)
          .where(eq(investmentProfiles.revision, profileRevision));
      }
      await database.db.delete(mandates).where(eq(mandates.id, id));
    } finally {
      await database.close();
    }
  });
  await migrateTestDatabase(database);
  const repo = createMandateRepository(database.db);
  // Claiming is installation-wide. An integration test must never take over
  // work from an owner's real installation.
  assert.deepEqual(
    await repo.list(),
    [],
    "Use a test database with no investor mandates."
  );
  assert.deepEqual(
    await readInvestmentProfile(database.db),
    { profile: null, revision: null },
    "Use a test database with no investment profile."
  );
  const input = {
    requestId: id,
    cik: "320193",
    question: "How did inventory change?",
    cadence: "weekly" as const,
  };
  const [created, replayed] = await Promise.all([
    repo.create(input),
    repo.create(input),
  ]);
  assert.deepEqual(replayed, created);
  assert.equal(created.cik, "0000320193");
  await assert.rejects(
    repo.create({ ...input, question: "Different instruction" }),
    MandateConflictError
  );
  await t.test(
    "issuer-native SMIC and legacy SEC mandates keep distinct sources and leases",
    async () => {
      const nativeId = randomUUID();
      const nativeInput = {
        requestId: nativeId,
        source: "smic" as const,
        issuerId: "688981" as const,
        question: "核对经营利润",
        cadence: "weekly" as const,
      };
      try {
        assert.deepEqual(enabledMandateSources(undefined), ["smic"]);
        assert.deepEqual(enabledMandateSources("Milo qa@example.com"), [
          "sec",
          "smic",
        ]);
        assert.equal(
          createMandateSchema.safeParse({
            ...nativeInput,
            issuerId: "0000000001",
          }).success,
          false
        );
        const native = await repo.create(nativeInput);
        assert.equal(native.cik, null);
        assert.equal(native.source, "smic");
        assert.deepEqual(
          await repo.create({
            requestId: id,
            source: "sec",
            issuerId: "320193",
            question: input.question,
            cadence: input.cadence,
          }),
          created
        );
        await assert.rejects(
          repo.create({ ...nativeInput, requestId: id }),
          MandateConflictError
        );
        assert.equal(await repo.claimDue([]), null);
        const job = await repo.claimDue(["smic"]);
        assert.ok(job);
        assert.deepEqual(
          [job.id, job.source, job.issuerId, job.cik],
          [nativeId, "smic", "688981", null]
        );
        const filing: StoredFilingEvidence = {
          source: "smic",
          accession: "smic-2026q3-1111111111111111",
          form: "季度业绩公告",
          filedOn: "2026-11-13",
          title: "Quarterly results",
          url: "https://smic.cdn.shwebspace.com/uploads/example/report.pdf",
          summary: "Synthetic statement.",
        };
        assert.equal(
          storedFilingEvidenceSchema.safeParse({
            ...filing,
            url: "https://example.org/uploads/example/report.pdf",
          }).success,
          false
        );
        assert.equal(
          storedFilingEvidenceSchema.safeParse({
            ...filing,
            url: "https://user:pw@smic.cdn.shwebspace.com/uploads/report.pdf?x=1",
          }).success,
          false
        );
        await assert.rejects(
          repo.completeCheck(nativeId, job.lease, [
            {
              form: "10-Q",
              filedOn: filing.filedOn,
              title: "SEC report",
              summary: "Fixture",
              accession: "0000320193-26-000001",
              url: "https://www.sec.gov/Archives/edgar/data/320193/000032019326000001/index.htm",
            },
          ]),
          { message: "Filing does not belong to this mandate." }
        );
        await repo.completeCheck(nativeId, job.lease, [filing]);
        const decision = await recordFilingDecision(
          database.db,
          nativeId,
          filing.accession,
          { requestId: randomUUID(), assessment: "keep", note: "按原文核对" }
        );
        assert.ok(decision);
        assert.deepEqual(
          await listFilingDecisions(database.db, nativeId, null),
          { entries: [{ filing, decision }], nextCursor: null }
        );
        const latest = (await repo.list()).find((m) => m.id === nativeId);
        assert.equal(
          mandateSchema.parse(latest).findings[0]?.latestDecision?.note,
          decision.note
        );
        assert.equal(await repo.claimDue(["smic"]), null);
      } finally {
        await database.db.delete(mandates).where(eq(mandates.id, nativeId));
      }
    }
  );
  const first = await repo.claimDue();
  assert.ok(first);
  assert.equal(first.latestAccession, null);
  assert.equal(first.investmentProfile, null);
  const profile = {
    horizon: "Five years",
    criteria: "Use operating cash flow",
  };
  const savedProfile = await saveInvestmentProfile(database.db, {
    expectedRevision: null,
    profile,
  });
  assert.ok(savedProfile);
  profileRevision = savedProfile.revision;
  assert.deepEqual(await readInvestmentProfile(database.db), savedProfile);
  assert.equal(
    await saveInvestmentProfile(database.db, {
      expectedRevision: null,
      profile: { ...profile, criteria: "Outdated draft" },
    }),
    null
  );

  assert.equal(await repo.claimDue(), null);
  const evidence: FilingEvidence = {
    accession: "0000320193-26-000001",
    form: "10-Q",
    filedOn: "2026-07-01",
    title: "Example",
    url: "https://www.sec.gov/Archives/edgar/data/320193/000032019326000001/example.htm",
    summary: "The quarterly filing is available.",
  };
  await repo.change(id, "pause");
  assert.equal(await repo.completeCheck(id, first.lease, [evidence]), false);
  assert.equal(await repo.claimDue(), null);
  await repo.change(id, "resume");
  const second = await repo.claimDue();
  assert.ok(second);
  assert.deepEqual(second.investmentProfile, profile);
  const cleared = await saveInvestmentProfile(database.db, {
    expectedRevision: savedProfile.revision,
    profile: null,
  });
  assert.ok(cleared);
  profileRevision = cleared.revision;
  assert.equal(cleared.profile, null);
  assert.equal(
    await saveInvestmentProfile(database.db, {
      expectedRevision: savedProfile.revision,
      profile,
    }),
    null
  );

  await database.db
    .update(mandates)
    .set({ leaseExpiresAt: new Date(0) })
    .where(eq(mandates.id, id));
  const recovered = await repo.claimDue();
  assert.ok(recovered);
  assert.equal(recovered.investmentProfile, null);
  assert.notEqual(recovered.lease, second.lease);
  assert.equal(await repo.failCheck(id, second.lease), false);
  assert.equal(await repo.completeCheck(id, second.lease, [evidence]), false);
  assert.equal(
    await repo.completeCheck(id, recovered.lease, [evidence, evidence]),
    true
  );
  const [checked] = await repo.list();
  assert.ok(checked?.checkedAt && checked.nextCheckAt);
  assert.equal(
    new Date(checked.nextCheckAt).getTime() -
      new Date(checked.checkedAt).getTime(),
    7 * 24 * 3600 * 1000
  );
  assert.deepEqual(checked.findings, [{ ...evidence, latestDecision: null }]);
  assert.equal(await repo.claimDue(), null);
  // Reactivation schedules another check; a read-only replay of "resume" does
  // not interrupt an already claimed run.
  await repo.change(id, "pause");
  await repo.change(id, "resume");
  const [a, b] = await Promise.all([repo.claimDue(), repo.claimDue()]);
  const next = a ?? b;
  assert.ok(next);
  assert.ok(!(a && b));
  assert.equal(next.latestAccession, evidence.accession);
  await repo.change(id, "resume");
  function secFixture(accession: string) {
    return {
      ...evidence,
      accession,
      url: `https://www.sec.gov/Archives/edgar/data/320193/${accession.replaceAll("-", "")}/example.htm`,
    };
  }
  const newer = secFixture("0000320193-26-000002");
  assert.equal(await repo.completeCheck(id, next.lease, [newer], true), true);
  const catchup = await repo.claimDue();
  assert.ok(catchup);
  assert.equal(catchup.latestAccession, newer.accession);
  const [beforeFailure] = await repo.list();
  assert.ok(beforeFailure);
  assert.equal(await repo.failCheck(id, catchup.lease), true);
  const [failed] = await repo.list();
  assert.ok(failed?.nextCheckAt);
  assert.equal(failed.lastCheckFailed, true);
  assert.equal(failed.checkedAt, beforeFailure.checkedAt);
  assert.deepEqual(
    failed.findings,
    [newer, evidence].map((item) => ({ ...item, latestDecision: null }))
  );
  assert.equal(await repo.claimDue(), null);
  await t.test(
    "recorded judgments remain linked to the source, append-only and retry-safe",
    async () => {
      const judgmentInput = {
        requestId: randomUUID(),
        assessment: "keep" as const,
        note: "My original assessment.",
      };
      assert.equal(
        await recordFilingDecision(
          database.db,
          id,
          "0000320193-26-999999",
          judgmentInput
        ),
        null
      );
      const post = () =>
        recordFilingDecision(
          database.db,
          id,
          evidence.accession,
          judgmentInput
        );
      const [firstDecision, retry] = await Promise.all([post(), post()]);
      assert.ok(firstDecision);
      assert.deepEqual(retry, firstDecision);
      await assert.rejects(
        recordFilingDecision(database.db, id, evidence.accession, {
          ...judgmentInput,
          note: "Different",
        }),
        MandateConflictError
      );
      await assert.rejects(
        recordFilingDecision(database.db, id, newer.accession, judgmentInput),
        MandateConflictError
      );
      const revised = await recordFilingDecision(
        database.db,
        id,
        evidence.accession,
        { requestId: randomUUID(), assessment: "revisit", note: "" }
      );
      const [current] = await repo.list();
      assert.deepEqual(
        current?.findings.find((item) => item.accession === evidence.accession)
          ?.latestDecision,
        revised
      );
      await Promise.all(
        Array.from({ length: 19 }, (_, i) =>
          recordFilingDecision(database.db, id, newer.accession, {
            requestId: randomUUID(),
            assessment: "insufficient",
            note: String(i),
          })
        )
      );
      const firstPage = await listFilingDecisions(database.db, id, null);
      assert.ok(firstPage?.nextCursor);
      assert.equal(firstPage.entries.length, 20);
      const nextPage = await listFilingDecisions(
        database.db,
        id,
        BigInt(firstPage.nextCursor)
      );
      assert.deepEqual(nextPage, {
        entries: [{ decision: firstDecision, filing: evidence }],
        nextCursor: null,
      });
      await repo.change(id, "pause");
      await repo.change(id, "resume");
      const job = await repo.claimDue();
      assert.ok(job);
      const later = Array.from({ length: 10 }, (_, i) =>
        secFixture(`0000320193-26-${String(i + 10).padStart(6, "0")}`)
      );
      await repo.completeCheck(id, job.lease, later);
      const [capped] = await repo.list();
      assert.equal(capped?.findings.length, 10);
      assert.ok(
        !capped.findings.some((item) => item.accession === evidence.accession)
      );
      assert.deepEqual(
        await listFilingDecisions(
          database.db,
          id,
          BigInt(firstPage.nextCursor)
        ),
        nextPage
      );
    }
  );
  const ended = await repo.change(id, "stop");
  assert.equal(ended?.nextCheckAt, null);
  assert.deepEqual(ended, await repo.change(id, "stop"));
  await assert.rejects(repo.change(id, "resume"), MandateConflictError);
});
