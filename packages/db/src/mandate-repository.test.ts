import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  createFilingDecisionSchema,
  createMandateSchema,
  enabledMandateSources,
  type FilingEvidence,
  mandateSchema,
  type StoredFilingEvidence,
  storedFilingEvidenceSchema,
} from "@milo/contracts";
import { eq, inArray } from "drizzle-orm";
import {
  createDatabase,
  createMandateRepository,
  listFilingDecisions,
  MandateConflictError,
  readInvestmentProfile,
  recordFilingDecision,
  saveInvestmentProfile,
  saveIssuerThesis,
} from "./index.js";
import {
  investmentProfiles,
  issuerThesisRevisions,
  mandates,
} from "./schema.js";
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
  const noPriorReview = {
    questionAtReview: input.question,
    priorDecision: null,
    followUpSummary: null,
    thesisAtReview: null,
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
          {
            entries: [
              {
                filing: {
                  ...filing,
                  ...noPriorReview,
                  questionAtReview: nativeInput.question,
                },
                decision,
              },
            ],
            nextCursor: null,
          }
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
  assert.deepEqual(checked.findings, [
    { ...evidence, ...noPriorReview, latestDecision: null },
  ]);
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
    [newer, evidence].map((item) => ({
      ...item,
      ...noPriorReview,
      latestDecision: null,
    }))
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
        entries: [
          {
            decision: firstDecision,
            filing: { ...evidence, ...noPriorReview },
          },
        ],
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
  await t.test(
    "the next disclosure uses the investor's current instruction and preserves its source",
    async (reviewTest) => {
      const ownerId = randomUUID();
      const owner = await repo.create({ ...input, requestId: ownerId });
      reviewTest.after(() =>
        database.db.delete(mandates).where(eq(mandates.id, ownerId))
      );
      assert.equal(owner.reviewContext, null);
      const firstJob = await repo.claimDue();
      assert.ok(firstJob?.id === ownerId);
      assert.equal(firstJob.reviewContext, null);
      assert.equal(firstJob.priorFilingEvidence, null);
      await repo.completeCheck(ownerId, firstJob.lease, [evidence], true);
      const obsoleteJob = await repo.claimDue();
      assert.ok(obsoleteJob);
      const request = {
        requestId: randomUUID(),
        assessment: "revisit" as const,
        note: "What might change my view?",
        followUpQuestion: "Compare cash flow",
        expectedPriorDecisionId: null,
      };
      const post = (
        draft: Parameters<typeof recordFilingDecision>[3],
        filing = evidence
      ) => recordFilingDecision(database.db, ownerId, filing.accession, draft);
      assert.equal(
        createFilingDecisionSchema.safeParse({
          ...request,
          followUpQuestion: "x".repeat(1001),
        }).success,
        false
      );
      const saved = await post(request);
      assert.ok(saved);
      assert.equal(await repo.failCheck(ownerId, obsoleteJob.lease), false);
      assert.equal(
        await repo.completeCheck(ownerId, obsoleteJob.lease, []),
        false
      );
      const claimed = await repo.claimDue();
      assert.ok(claimed?.reviewContext);
      assert.deepEqual(claimed.priorFilingEvidence, {
        summary: evidence.summary,
        followUpSummary: null,
      });
      assert.deepEqual(claimed.reviewContext, {
        decisionId: saved.id,
        createdAt: saved.createdAt,
        assessment: saved.assessment,
        note: saved.note,
        followUpQuestion: request.followUpQuestion,
        accession: evidence.accession,
        filedOn: evidence.filedOn,
        title: evidence.title,
        url: evidence.url,
      });
      // A simultaneous edit from a second device loses its optimistic write.
      const edits = ["mobile", "desktop"].map((note) =>
        post({
          requestId: randomUUID(),
          expectedPriorDecisionId: saved.id,
          assessment: "keep",
          note,
        })
      );
      const results = await Promise.allSettled(edits);
      const succeeded = results.find((result) => result.status === "fulfilled");
      const conflicted = results.find((result) => result.status === "rejected");
      assert.ok(succeeded?.value);
      assert.ok(conflicted?.reason instanceof MandateConflictError);
      assert.equal(conflicted.reason.code, "decision_changed");
      const current = succeeded.value;
      assert.equal(current.followUpQuestion, request.followUpQuestion);
      assert.equal(await repo.completeCheck(ownerId, claimed.lease, []), false);
      const research = await repo.claimDue();
      assert.ok(research?.reviewContext);
      assert.equal(research.reviewContext.decisionId, current.id);
      // A retry, or a judgment on a different mandate for the same disclosure,
      // must not fence the job or move either schedule.
      assert.deepEqual(await post(request), saved);
      await assert.rejects(
        post({ ...request, followUpQuestion: "different" }),
        MandateConflictError
      );
      await recordFilingDecision(database.db, id, evidence.accession, {
        requestId: randomUUID(),
        assessment: "revisit",
        note: "Separate mandate",
        followUpQuestion: "Unrelated",
      });
      assert.equal(
        (await repo.list()).find((m) => m.id === id)?.nextCheckAt,
        null
      );
      assert.equal(await repo.claimDue(), null);
      const batch = [
        "2026-06-01",
        evidence.filedOn,
        "2026-08-01",
        "2026-08-02",
      ].map((filedOn, index) => ({
        ...secFixture(`0000320193-26-00001${index}`),
        filedOn,
      }));
      const [before, sameDate, after, unaddressed] = batch;
      assert.ok(before && sameDate && after && unaddressed);
      const followUp = {
        accession: after.accession,
        summary: "Cash flow increased in the later disclosure.",
      };
      assert.throws(
        () =>
          repo.completeCheck(ownerId, research.lease, batch, false, [
            { ...followUp, accession: evidence.accession },
          ]),
        { message: "Unexpected follow-up result for this filing batch." }
      );
      assert.throws(
        () =>
          repo.completeCheck(ownerId, research.lease, batch, false, [
            followUp,
            followUp,
          ]),
        { message: "Unexpected follow-up result for this filing batch." }
      );
      assert.equal(
        await repo.completeCheck(ownerId, research.lease, batch, true, [
          { ...followUp, accession: before.accession },
          { ...followUp, accession: sameDate.accession },
          followUp,
        ]),
        true
      );
      const read = async () => {
        const mandate = (await repo.list()).find((m) => m.id === ownerId);
        assert.ok(mandate);
        return mandate;
      };
      const published = await read();
      assert.deepEqual(published.reviewContext, research.reviewContext);
      for (const filing of [before, sameDate]) {
        assert.deepEqual(
          published.findings.find((f) => f.accession === filing.accession),
          { ...filing, ...noPriorReview, latestDecision: null }
        );
      }
      const publication = {
        ...after,
        questionAtReview: input.question,
        thesisAtReview: null,
        priorDecision: research.reviewContext,
        followUpSummary: followUp.summary,
      };
      assert.deepEqual(
        published.findings.find((f) => f.accession === after.accession),
        {
          ...publication,
          latestDecision: null,
        }
      );
      assert.deepEqual(
        published.findings.find((f) => f.accession === unaddressed.accession),
        {
          ...unaddressed,
          questionAtReview: input.question,
          thesisAtReview: null,
          priorDecision: research.reviewContext,
          followUpSummary: null,
          latestDecision: null,
        }
      );
      const raw = await database.db.query.mandateFindings.findFirst({
        where: (finding, { and }) =>
          and(
            eq(finding.mandateId, ownerId),
            eq(finding.accession, after.accession)
          ),
        columns: { evidence: true },
      });
      assert.deepEqual(raw?.evidence, after);
      // The most recent filing in the batch is not the one the investor marked.
      const onSpecificFiling = await post(
        {
          requestId: randomUUID(),
          assessment: "keep",
          note: "Private investment judgment",
          followUpQuestion: "下次继续看这个指标",
          expectedPriorDecisionId: current.id,
        },
        after
      );
      assert.ok(onSpecificFiling);
      const grounded = await repo.claimDue();
      assert.equal(grounded?.reviewContext?.decisionId, onSpecificFiling.id);
      assert.deepEqual(grounded?.priorFilingEvidence, {
        summary: after.summary,
        followUpSummary: followUp.summary,
      });
      await repo.change(ownerId, "pause");
      const clearedQuestion = await post(
        {
          requestId: randomUUID(),
          assessment: "insufficient",
          followUpQuestion: "  ",
          expectedPriorDecisionId: onSpecificFiling.id,
        },
        after
      );
      assert.ok(clearedQuestion);
      assert.equal(clearedQuestion.followUpQuestion, "");
      const paused = await read();
      assert.equal(paused.nextCheckAt, null);
      assert.equal(paused.reviewContext?.accession, after.accession);
      assert.equal(await repo.claimDue(), null);
      await repo.change(ownerId, "resume");
      const last = await repo.claimDue();
      assert.ok(last);
      assert.equal(last.reviewContext?.decisionId, clearedQuestion.id);
      assert.equal(last.priorFilingEvidence, null);
      const newest = {
        ...secFixture("0000320193-26-000020"),
        filedOn: "2026-09-01",
      };
      assert.equal(
        await repo.completeCheck(ownerId, last.lease, [after, newest], false, [
          { ...followUp, summary: "Replayed annotation" },
          { ...followUp, accession: newest.accession },
        ]),
        true
      );
      const closed = await repo.change(ownerId, "stop");
      assert.deepEqual(
        closed?.findings.find((f) => f.accession === after.accession),
        {
          ...publication,
          latestDecision: clearedQuestion,
        }
      );
      assert.deepEqual(
        closed?.findings.find((f) => f.accession === newest.accession),
        {
          ...newest,
          questionAtReview: input.question,
          thesisAtReview: null,
          priorDecision: last.reviewContext,
          followUpSummary: null,
          latestDecision: null,
        }
      );
      const timeline = await listFilingDecisions(database.db, ownerId, null);
      assert.deepEqual(timeline?.entries[0], {
        decision: clearedQuestion,
        filing: publication,
      });
      assert.equal((await read()).nextCheckAt, null);
    }
  );

  await t.test(
    "a carried follow-up stays bound to the finding that introduced its current run",
    async (ctx) => {
      const filings = ["A", "B", "C"].map((summary, i) => ({
        ...secFixture(`0000320193-26-00003${i}`),
        filedOn: `2026-0${i + 1}-15`,
        summary,
      }));
      const [january, february, march] = filings;
      assert.ok(january && february && march);
      const setup = async () => {
        const mandateId = randomUUID();
        await repo.create({ ...input, requestId: mandateId });
        ctx.after(() =>
          database.db.delete(mandates).where(eq(mandates.id, mandateId))
        );
        const job = await repo.claimDue();
        assert.ok(job?.id === mandateId);
        await repo.completeCheck(mandateId, job.lease, filings);
        await repo.change(mandateId, "pause");
        return mandateId;
      };
      const mandateId = await setup();
      const otherMandate = await setup();
      const decide = async (
        owner: string,
        accession: string,
        followUpQuestion?: string
      ) => {
        const decision = await recordFilingDecision(
          database.db,
          owner,
          accession,
          {
            requestId: randomUUID(),
            assessment: "revisit",
            note: "Private note",
            ...(followUpQuestion !== undefined && { followUpQuestion }),
          }
        );
        assert.ok(decision);
        return decision.id;
      };
      const check = async (
        decisionId: string,
        originSummary: string | null
      ) => {
        await repo.change(mandateId, "resume");
        const job = await repo.claimDue();
        assert.equal(job?.reviewContext?.decisionId, decisionId);
        assert.deepEqual(
          job?.priorFilingEvidence,
          originSummary === null
            ? null
            : {
                summary: originSummary,
                followUpSummary: null,
              }
        );
        await repo.change(mandateId, "pause");
      };
      const question = "这个指标下一期怎样？";
      await decide(mandateId, february.accession, question);
      await decide(otherMandate, march.accession, "other run");
      // The investor can review a newer filing and then revisit an older one.
      await decide(mandateId, march.accession);
      await check(await decide(mandateId, january.accession), february.summary);
      await check(await decide(mandateId, february.accession, ""), null);
      await check(
        await decide(mandateId, march.accession, question),
        march.summary
      );
      await decide(mandateId, january.accession, "现金余额环比呢？");
      await check(
        await decide(mandateId, january.accession, question),
        january.summary
      );
    }
  );

  await t.test(
    "revising a question preserves the cursor and the original question on each finding and judgment",
    async (ctx) => {
      const mandateId = randomUUID();
      const original = { ...input, requestId: mandateId };
      const initial = await repo.create(original);
      ctx.after(() =>
        database.db.delete(mandates).where(eq(mandates.id, mandateId))
      );
      assert.equal(initial.questionRevision, 1);
      const initialJob = await repo.claimDue();
      assert.ok(initialJob?.id === mandateId);
      await repo.completeCheck(mandateId, initialJob.lease, [evidence], true);
      const judgment = await recordFilingDecision(
        database.db,
        mandateId,
        evidence.accession,
        {
          requestId: randomUUID(),
          assessment: "revisit",
          note: "Retain this reasoning",
          followUpQuestion: "Operating cash flow?",
        }
      );
      const oldJob = await repo.claimDue();
      assert.ok(oldJob?.id === mandateId);
      const firstEdit = {
        action: "revise-question" as const,
        requestId: randomUUID(),
        expectedQuestionRevision: 1,
        question: "Compare gross margin year-over-year.",
      };
      const edited = await repo.reviseQuestion(mandateId, firstEdit);
      assert.ok(edited);
      assert.equal(edited.questionRevision, 2);
      assert.equal(edited.findings[0]?.questionAtReview, original.question);
      assert.equal(edited.reviewContext?.decisionId, judgment?.id);
      assert.deepEqual(await repo.reviseQuestion(mandateId, firstEdit), edited);
      assert.deepEqual(await repo.create(original), edited);
      await assert.rejects(
        repo.create({ ...original, question: firstEdit.question }),
        MandateConflictError
      );
      await assert.rejects(
        repo.reviseQuestion(mandateId, { ...firstEdit, question: "Reused ID" }),
        MandateConflictError
      );
      assert.equal(
        await repo.completeCheck(mandateId, oldJob.lease, [evidence]),
        false
      );
      assert.equal(await repo.failCheck(mandateId, oldJob.lease), false);

      const newJob = await repo.claimDue();
      assert.ok(newJob?.id === mandateId);
      assert.equal(newJob.latestAccession, evidence.accession);
      assert.equal(newJob.question, firstEdit.question);
      assert.equal(
        newJob.reviewContext?.followUpQuestion,
        "Operating cash flow?"
      );
      const secondFiling = {
        ...secFixture("0000320193-26-000070"),
        filedOn: "2026-12-01",
      };
      await repo.completeCheck(mandateId, newJob.lease, [
        evidence,
        secondFiling,
      ]);
      const pausedMandate = await repo.change(mandateId, "pause");
      assert.equal(
        pausedMandate?.findings.find((f) => f.accession === evidence.accession)
          ?.questionAtReview,
        original.question
      );
      assert.equal(
        pausedMandate?.findings.find(
          (f) => f.accession === secondFiling.accession
        )?.questionAtReview,
        firstEdit.question
      );
      const timeline = await listFilingDecisions(database.db, mandateId, null);
      assert.equal(
        timeline?.entries[0]?.filing.questionAtReview,
        original.question
      );
      assert.equal(timeline?.entries[0]?.decision.id, judgment?.id);

      const simultaneous = await Promise.allSettled(
        ["Cash?", "Revenue?"].map((question) =>
          repo.reviseQuestion(mandateId, {
            ...firstEdit,
            requestId: randomUUID(),
            expectedQuestionRevision: 2,
            question,
          })
        )
      );
      const accepted = simultaneous.find(
        (result) => result.status === "fulfilled"
      );
      const rejected = simultaneous.find(
        (result) => result.status === "rejected"
      );
      assert.ok(accepted?.value);
      assert.equal(accepted.value.questionRevision, 3);
      assert.equal(accepted.value.status, "paused");
      assert.equal(accepted.value.nextCheckAt, null);
      assert.equal(rejected?.reason.code, "question_changed");
      assert.equal(await repo.claimDue(), null);
      assert.equal(
        (await repo.reviseQuestion(mandateId, firstEdit))?.question,
        accepted.value.question
      );
      const stopped = await repo.change(mandateId, "stop");
      assert.deepEqual(
        await repo.reviseQuestion(mandateId, firstEdit),
        stopped
      );
      await assert.rejects(
        repo.reviseQuestion(mandateId, {
          ...firstEdit,
          requestId: randomUUID(),
          expectedQuestionRevision: 3,
        }),
        { code: "mandate_stopped" }
      );
      assert.equal(await repo.reviseQuestion(randomUUID(), firstEdit), null);
    }
  );

  await t.test(
    "older clients on the migrated database save genuine initial questions and finding snapshots",
    async (ctx) => {
      const mandateId = randomUUID();
      ctx.after(() =>
        database.db.delete(mandates).where(eq(mandates.id, mandateId))
      );
      await database.pool.query(
        "INSERT INTO milo.investment_mandates (id, issuer_id, source, question, cadence, status) VALUES ($1, $2, 'sec', $3, 'weekly', 'paused')",
        [mandateId, created.issuerId, input.question]
      );
      const oldInsert = (filing: typeof evidence) =>
        database.pool.query(
          "INSERT INTO milo.mandate_findings (mandate_id, accession, filed_on, evidence) VALUES ($1, $2, $3, $4)",
          [mandateId, filing.accession, filing.filedOn, JSON.stringify(filing)]
        );
      await oldInsert(evidence);
      const changed = await repo.reviseQuestion(mandateId, {
        action: "revise-question",
        requestId: randomUUID(),
        expectedQuestionRevision: 1,
        question: "Track cash this quarter.",
      });
      assert.equal(changed?.findings[0]?.questionAtReview, input.question);
      const later = {
        ...secFixture("0000320193-26-000071"),
        filedOn: "2026-12-01",
      };
      await oldInsert(later);
      const replay = await repo.create({ ...input, requestId: mandateId });
      assert.equal(replay.questionRevision, 2);
      assert.equal(
        replay.findings.find((f) => f.accession === later.accession)
          ?.questionAtReview,
        changed?.question
      );
      assert.equal(
        replay.findings.find((f) => f.accession === evidence.accession)
          ?.questionAtReview,
        input.question
      );
    }
  );

  await t.test(
    "filings retain the investor's confirmed issuer thesis from publication, including on replay",
    async (context) => {
      const key = { source: "sec" as const, issuerId: "0000887766" };
      const mandateId = randomUUID();
      const revisions: string[] = [];
      context.after(async () => {
        await database.db.delete(mandates).where(eq(mandates.id, mandateId));
        if (revisions.length > 0) {
          await database.db
            .delete(issuerThesisRevisions)
            .where(inArray(issuerThesisRevisions.id, revisions));
        }
      });
      const writeThesis = async (
        expectedRevision: number,
        rationale: string
      ) => {
        const thesis = await saveIssuerThesis(database.db, key, {
          requestId: randomUUID(),
          expectedRevision,
          rationale,
          reviewQuestion: "How did gross margin change?",
        });
        revisions.push(thesis.id);
        return thesis;
      };
      const initial = await writeThesis(
        0,
        "An investor's first written thesis."
      );
      await repo.create({
        ...key,
        requestId: mandateId,
        cadence: "weekly",
        question: initial.reviewQuestion,
      });
      const firstClaim = await repo.claimDue(["sec"]);
      assert.equal(firstClaim?.id, mandateId);
      assert.ok(firstClaim);
      const initialFiling = {
        ...evidence,
        accession: "0000887766-26-000001",
        url: "https://www.sec.gov/Archives/edgar/data/887766/000088776626000001/results.htm",
      };
      await repo.completeCheck(
        mandateId,
        firstClaim.lease,
        [initialFiling],
        true
      );
      const nextClaim = await repo.claimDue(["sec"]);
      assert.ok(nextClaim);
      assert.equal(nextClaim.id, mandateId);
      // The original rationale stays private even when a reviewed question is delegated.
      assert.ok(!JSON.stringify(nextClaim).includes(initial.rationale));
      const revised = await writeThesis(
        1,
        "Updated after reading the first report."
      );
      const nextFiling = {
        ...initialFiling,
        accession: "0000887766-26-000002",
        url: "https://www.sec.gov/Archives/edgar/data/887766/000088776626000002/results.htm",
      };
      await repo.completeCheck(mandateId, nextClaim.lease, [
        initialFiling,
        nextFiling,
      ]);
      const mandate = (await repo.list()).find((item) => item.id === mandateId);
      assert.deepEqual(
        mandate?.findings.map((item) => item.thesisAtReview),
        [revised, initial]
      );
      await recordFilingDecision(
        database.db,
        mandateId,
        initialFiling.accession,
        { requestId: randomUUID(), assessment: "revisit" }
      );
      const history = await listFilingDecisions(database.db, mandateId, null);
      assert.deepEqual(history?.entries[0]?.filing.thesisAtReview, initial);
    }
  );
});
