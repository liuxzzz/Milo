import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  createFilingDecisionSchema,
  createMandateSchema,
  enabledMandateSources,
  type FilingEvidence,
  type FilingInboxCursor,
  type FilingInboxEntry,
  type FilingInboxScope,
  mandateActionSchema,
  mandateSchema,
  patchMandateSchema,
  type StoredFilingEvidence,
  storedFilingEvidenceSchema,
} from "@milo/contracts";
import { and, eq, inArray, sql } from "drizzle-orm";
import { changeChatMandate } from "./chat-mandate.js";
import {
  createDatabase,
  createMandateRepository,
  listFilingDecisions,
  listFilingInbox,
  MandateConflictError,
  readInvestmentProfile,
  recordFilingDecision,
  saveChatProfileField,
  saveInvestmentProfile,
  saveIssuerThesis,
  setFilingRead,
} from "./index.js";
import {
  investmentProfiles,
  issuerThesisRevisions,
  mandateFindings,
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
  await t.test(
    "chat retries cannot undo a newer preference or erase the other field",
    async () => {
      const rollback = new Error("Fixture finished");
      const request = randomUUID();
      await assert.rejects(
        database.db.transaction(async (tx) => {
          const edit = (editId: string, value: string) =>
            saveChatProfileField(tx, editId, "criteria", value, "append");
          assert.equal(await edit(request, "Inspect cash flow"), "saved");
          assert.equal(
            await saveChatProfileField(
              tx,
              randomUUID(),
              "horizon",
              "Five years",
              "replace"
            ),
            "saved"
          );
          assert.equal(await edit(randomUUID(), "Check debt"), "saved");
          assert.deepEqual((await readInvestmentProfile(tx)).profile, {
            criteria: "Inspect cash flow\nCheck debt",
            horizon: "Five years",
          });
          assert.equal(
            await saveChatProfileField(
              tx,
              randomUUID(),
              "criteria",
              "New criterion",
              "replace"
            ),
            "saved"
          );
          assert.equal(
            await edit(request, "Inspect cash flow"),
            "already_applied"
          );
          assert.equal(
            await edit(request, "Different instruction"),
            "conflict"
          );
          assert.deepEqual((await readInvestmentProfile(tx)).profile, {
            criteria: "New criterion",
            horizon: "Five years",
          });
          throw rollback;
        }),
        (error: unknown) => error === rollback
      );
    }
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
  assert.equal(created.lastCheckNewCount, null);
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
    goal: "Personal retirement goal",
    riskPreference: "Personal risk preference",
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
  assert.deepEqual(second.investmentProfile, {
    horizon: profile.horizon,
    criteria: profile.criteria,
  });
  assert.deepEqual((await readInvestmentProfile(database.db)).profile, profile);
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
  assert.equal(checked.lastCheckNewCount, 1);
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
  assert.equal(
    await repo.completeCheck(id, next.lease, [evidence, newer], true),
    true
  );
  const catchup = await repo.claimDue();
  assert.ok(catchup);
  assert.equal(catchup.latestAccession, newer.accession);
  const [beforeFailure] = await repo.list();
  assert.ok(beforeFailure);
  assert.equal(await repo.failCheck(id, catchup.lease), true);
  const [failed] = await repo.list();
  assert.ok(failed?.nextCheckAt);
  assert.equal(failed.lastCheckFailed, true);
  assert.equal(beforeFailure.lastCheckNewCount, 1);
  assert.equal(failed.lastCheckNewCount, 1);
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
        where: (finding) =>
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

test("filing inbox pages all mandates by collection time and persists owner read state", {
  skip: connectionString
    ? false
    : "Set MILO_TEST_DATABASE_URL to an isolated database.",
}, async (t) => {
  assert.ok(connectionString);
  const database = createDatabase({ connectionString });
  const { db } = database;
  const repo = createMandateRepository(db);
  const id = randomUUID();
  const otherId = randomUUID();
  t.after(async () => {
    try {
      await db.delete(mandates).where(inArray(mandates.id, [id, otherId]));
    } finally {
      await database.close();
    }
  });
  await migrateTestDatabase(database);
  assert.deepEqual(
    await repo.list(),
    [],
    "Use a test database with no investor mandates."
  );
  const draft = {
    requestId: id,
    cik: "320193",
    question: "Track inventory?",
    cadence: "weekly" as const,
  };
  await repo.create(draft);
  function filing(n: number): FilingEvidence {
    const accession = `0000320193-26-${String(n).padStart(6, "0")}`;
    return {
      accession,
      filedOn: n % 2 === 0 ? "2026-02-01" : "2026-01-01",
      form: "10-Q",
      title: "Fixture",
      summary: "Inventory by quarter.",
      url: `https://www.sec.gov/Archives/edgar/data/320193/${accession.replaceAll("-", "")}/example.htm`,
    };
  }
  const known = Array.from({ length: 12 }, (_, i) => filing(i + 1));
  const shared = filing(1);
  const claim = await repo.claimDue();
  assert.ok(claim);
  assert.equal(claim.id, id);
  assert.equal(await repo.completeCheck(id, claim.lease, known), true);
  const count = async () =>
    (await repo.list()).find((mandate) => mandate.id === id)?.lastCheckNewCount;
  assert.equal(await count(), 12);
  assert.equal(await repo.completeCheck(id, claim.lease, []), false);
  assert.equal(await count(), 12);
  // An older worker can complete a check on the same upgraded volume without
  // writing a count. Its result cannot inherit the preceding worker's number.
  await database.pool.query(
    "update milo.investment_mandates set checked_at = statement_timestamp() where id = $1",
    [id]
  );
  assert.equal(await count(), null);
  await repo.create({
    ...draft,
    requestId: otherId,
    question: "Track margins?",
  });
  // The old worker provided just these columns when inserting a finding.
  await database.pool.query(
    "insert into milo.mandate_findings (mandate_id, accession, filed_on, evidence) values ($1, $2, $3, $4)",
    [otherId, shared.accession, shared.filedOn, JSON.stringify(shared)]
  );
  async function readAll(scope: FilingInboxScope) {
    let cursor: FilingInboxCursor | null = null;
    const entries: FilingInboxEntry[] = [];
    do {
      // biome-ignore lint/performance/noAwaitInLoops: Each page supplies the next cursor.
      const page = await listFilingInbox(db, scope, cursor);
      assert.ok(page.entries.length <= 5);
      entries.push(...page.entries);
      if (page.nextCursor) {
        assert.equal(page.entries.length, 5);
        assert.notDeepEqual(page.nextCursor, cursor);
      }
      cursor = page.nextCursor;
    } while (cursor);
    return entries;
  }
  const initial = await readAll("unread");
  assert.equal(initial.length, 13);
  assert.ok(
    initial.every((entry) => entry.isRead === false && entry.collectedAt)
  );
  const otherShared = initial.find((entry) => entry.mandateId === otherId);
  assert.equal(otherShared?.filing.questionAtReview, "Track margins?");

  const collectedAt = new Date("2026-11-20T12:34:56.789Z");
  await db
    .update(mandateFindings)
    .set({ collectedAt })
    .where(inArray(mandateFindings.mandateId, [id, otherId]));
  // Old records survive an upgrade with both values unknown.
  const archived = Array.from({ length: 7 }, (_, i) => filing(101 + i));
  await db.insert(mandateFindings).values(
    archived.map((item) => ({
      mandateId: id,
      accession: item.accession,
      filedOn: item.filedOn,
      evidence: item,
      questionAtReview: draft.question,
      collectedAt: null,
      isRead: null,
    }))
  );
  const atKey = { mandateId: id, accession: shared.accession };
  const marked = { ...atKey, isRead: true };
  assert.deepEqual(await setFilingRead(db, marked), marked);
  assert.deepEqual(await setFilingRead(db, marked), marked);
  assert.equal(
    await setFilingRead(db, { ...marked, accession: filing(999).accession }),
    null
  );
  await repo.change(otherId, "pause");
  await repo.change(id, "pause");
  await repo.change(id, "resume");
  const replay = await repo.claimDue();
  assert.ok(replay);
  assert.equal(await repo.completeCheck(id, replay.lease, [shared]), true);
  assert.equal(await count(), 0);
  const judgment = await recordFilingDecision(db, otherId, shared.accession, {
    requestId: randomUUID(),
    assessment: "keep",
    note: "Saved judgment, no read marker.",
  });
  const all = await readAll("all");
  const sortByFiled = (
    a: { mandateId: string; filing: FilingEvidence },
    b: { mandateId: string; filing: FilingEvidence }
  ) =>
    b.filing.filedOn.localeCompare(a.filing.filedOn) ||
    b.mandateId.localeCompare(a.mandateId) ||
    b.filing.accession.localeCompare(a.filing.accession);
  const expected = [
    ...[
      ...known.map((item) => ({ mandateId: id, filing: item })),
      { mandateId: otherId, filing: shared },
    ].sort(sortByFiled),
    ...archived
      .map((item) => ({ mandateId: id, filing: item }))
      .sort(sortByFiled),
  ];
  const key = (item: { mandateId: string; filing: FilingEvidence }) => [
    item.mandateId,
    item.filing.accession,
  ];
  assert.deepEqual(all.map(key), expected.map(key));
  assert.ok(
    all
      .slice(0, 13)
      .every((item) => item.collectedAt === collectedAt.toISOString())
  );
  assert.ok(
    all
      .slice(13)
      .every((item) => item.collectedAt === null && item.isRead === null)
  );
  const sibling = all.find((item) => item.mandateId === otherId);
  assert.equal(sibling?.isRead, false);
  assert.deepEqual(sibling?.filing.latestDecision, judgment);
  const original = all.find(
    (item) =>
      item.mandateId === id && item.filing.accession === shared.accession
  );
  assert.equal(original?.isRead, true);
  assert.equal(original.filing.questionAtReview, draft.question);
  assert.equal(original.filing.latestDecision, null);
  assert.deepEqual(
    (await readAll("unread")).map(key),
    all.filter((entry) => entry.isRead === false).map(key)
  );
  const manual = {
    mandateId: id,
    accession: filing(101).accession,
    isRead: false,
  };
  assert.deepEqual(await setFilingRead(db, manual), manual);
  const manuallyUnread = (await readAll("unread")).at(-1);
  assert.equal(manuallyUnread?.filing.accession, manual.accession);
  assert.equal(manuallyUnread?.collectedAt, null);
  // A newly collected January filing ranks ahead of February disclosures.
  await db
    .update(mandateFindings)
    .set({ collectedAt: new Date("2026-11-21T12:34:56.789Z") })
    .where(eq(mandateFindings.mandateId, otherId));
  const { entries: latest } = await listFilingInbox(db, "all", null);
  assert.equal(latest[0]?.mandateId, otherId);
  assert.equal(latest[0]?.filing.filedOn, "2026-01-01");
  assert.equal(latest[1]?.filing.filedOn, "2026-02-01");

  // The mandate uses publication date first. Among the February filings,
  // the newest collection beats larger IDs and legacy unknown timestamps.
  await db
    .update(mandateFindings)
    .set({ collectedAt: new Date("2026-11-21T12:34:56.789Z") })
    .where(
      and(
        eq(mandateFindings.mandateId, id),
        eq(mandateFindings.accession, filing(2).accession)
      )
    );
  await db
    .update(mandateFindings)
    .set({ collectedAt: new Date("2026-11-22T12:34:56.789Z") })
    .where(
      and(
        eq(mandateFindings.mandateId, id),
        eq(mandateFindings.accession, shared.accession)
      )
    );
  const current = (await repo.list()).find((row) => row.id === id);
  assert.deepEqual(
    current?.findings.map((row) => row.accession),
    [2, 12, 10, 8, 6, 4, 106, 104, 102, 1].map((n) => filing(n).accession)
  );
  const [firstByCollection] = await readAll("all");
  assert.equal(firstByCollection?.filing.accession, shared.accession);
  assert.equal(firstByCollection?.mandateId, id);
});

test("retrying a failed check changes only its backoff and honors the current lease and schedule", {
  skip: connectionString
    ? false
    : "Set MILO_TEST_DATABASE_URL to an isolated database.",
}, async (t) => {
  assert.ok(connectionString);
  const database = createDatabase({ connectionString });
  const { db } = database;
  const repo = createMandateRepository(db);
  const id = randomUUID();
  const sources = ["sec"] as const;
  t.after(async () => {
    try {
      await db.delete(mandates).where(eq(mandates.id, id));
    } finally {
      await database.close();
    }
  });
  await migrateTestDatabase(database);
  assert.deepEqual(
    await repo.list(),
    [],
    "Use a test database with no investor mandates."
  );
  const read = async () => {
    const [mandate] = await repo.list();
    assert.ok(mandate);
    return mandate;
  };
  // Include internal columns and PostgreSQL precision in the no-mutation checks.
  const raw = async () => {
    const { rows } = await database.pool.query<{
      record: Record<string, unknown>;
    }>(
      "select to_jsonb(m) as record from milo.investment_mandates m where id = $1",
      [id]
    );
    assert.ok(rows[0]);
    return rows[0].record;
  };
  const created = await repo.create({
    requestId: id,
    source: "sec",
    issuerId: "320193",
    question: "Check cash flows.",
    cadence: "weekly",
  });
  assert.equal(created.retryState, null);
  assert.ok(created.nextCheckAt);
  assert.equal(
    await repo.retryCheck(randomUUID(), created.nextCheckAt, sources),
    null
  );
  assert.deepEqual(
    await repo.retryCheck(id, created.nextCheckAt, sources),
    created
  );
  assert.equal(
    patchMandateSchema.safeParse({ action: "retry-check" }).success,
    false
  );
  assert.equal(
    patchMandateSchema.safeParse({
      action: "retry-check",
      expectedNextCheckAt: "yesterday",
    }).success,
    false
  );
  assert.equal(
    mandateActionSchema.safeParse({ action: "retry-check" }).success,
    false
  );
  const initial = await repo.claimDue(sources);
  assert.ok(initial);
  assert.equal(await repo.failCheck(id, initial.lease), true);
  await db
    .update(mandates)
    .set({
      nextCheckAt: sql`date_trunc('milliseconds', ${mandates.nextCheckAt}) + interval '789 microseconds'`,
    })
    .where(eq(mandates.id, id));
  const scheduled = await read();
  assert.equal(scheduled.retryState, "scheduled");
  const token = scheduled.nextCheckAt;
  assert.ok(token);
  assert.ok(token.endsWith("789Z"));
  assert.deepEqual(
    patchMandateSchema.parse({
      action: "retry-check",
      expectedNextCheckAt: token,
    }),
    { action: "retry-check", expectedNextCheckAt: token }
  );
  assert.equal(
    patchMandateSchema.safeParse({
      action: "retry-check",
      expectedNextCheckAt: token.replace("Z", "1Z"),
    }).success,
    false
  );
  const original = await raw();
  const truncated = new Date(token).toISOString();
  assert.deepEqual(await repo.retryCheck(id, truncated, sources), scheduled);
  await assert.rejects(repo.retryCheck(id, token, ["smic"]), {
    code: "source_unavailable",
  });
  assert.deepEqual(await raw(), original);
  const [queued, replay] = await Promise.all([
    repo.retryCheck(id, token, sources),
    repo.retryCheck(id, token, sources),
  ]);
  assert.ok(queued?.nextCheckAt);
  assert.equal(queued.retryState, "queued");
  assert.equal(queued.lastCheckFailed, true);
  assert.deepEqual(queued, replay);
  const queuedRow = await raw();
  assert.notEqual(original.next_check_at, queuedRow.next_check_at);
  assert.deepEqual(queuedRow, {
    ...original,
    next_check_at: queuedRow.next_check_at,
  });
  const claim = await repo.claimDue(sources);
  assert.ok(claim);
  assert.equal((await read()).retryState, "checking");
  // Even if this lease has a future schedule, its worker must retain ownership.
  await db
    .update(mandates)
    .set({
      nextCheckAt: sql`statement_timestamp() + interval '1 minute'`,
    })
    .where(eq(mandates.id, id));
  const inFlight = await read();
  assert.ok(inFlight.nextCheckAt);
  assert.equal(inFlight.retryState, "checking");
  assert.equal("lease" in inFlight || "leaseExpiresAt" in inFlight, false);
  const leasedRow = await raw();
  assert.deepEqual(
    await repo.retryCheck(id, inFlight.nextCheckAt, sources),
    inFlight
  );
  assert.deepEqual(await raw(), leasedRow);
  assert.equal(await repo.claimDue(sources), null);

  assert.equal(await repo.failCheck(id, claim.lease), true);
  const failedAgain = await read();
  assert.ok(failedAgain.nextCheckAt);
  assert.equal(failedAgain.retryState, "scheduled");
  assert.notEqual(failedAgain.nextCheckAt, token);
  assert.deepEqual(await repo.retryCheck(id, token, sources), failedAgain);
  assert.equal(
    (await repo.retryCheck(id, failedAgain.nextCheckAt, sources))?.retryState,
    "queued"
  );
  const second = await repo.claimDue(sources);
  assert.ok(second);
  await db
    .update(mandates)
    .set({ leaseExpiresAt: new Date(0) })
    .where(eq(mandates.id, id));
  assert.equal((await read()).retryState, "queued");
  const recovered = await repo.claimDue(sources);
  assert.ok(recovered);
  assert.equal(await repo.completeCheck(id, second.lease, []), false);
  assert.equal(await repo.completeCheck(id, recovered.lease, []), true);
  const completed = await read();
  assert.equal(completed.retryState, null);
  assert.equal(completed.lastCheckFailed, false);
  assert.equal(completed.lastCheckNewCount, 0);
  assert.deepEqual(
    await repo.retryCheck(id, failedAgain.nextCheckAt, sources),
    completed
  );
  assert.equal((await repo.change(id, "pause"))?.retryState, null);
  await assert.rejects(repo.retryCheck(id, token, sources), {
    code: "mandate_inactive",
  });
  assert.equal((await repo.change(id, "stop"))?.retryState, null);
  await assert.rejects(repo.retryCheck(id, token, sources), {
    code: "mandate_inactive",
  });
  assert.equal((await read()).status, "stopped");
});

test("chat mandate changes resolve a single issuer atomically and cannot replay over later changes", {
  skip: connectionString
    ? false
    : "Set MILO_TEST_DATABASE_URL to an isolated database.",
}, async (t) => {
  assert.ok(connectionString);
  const database = createDatabase({ connectionString });
  const repo = createMandateRepository(database.db);
  const issuer = { source: "smic", issuerId: "688981" } as const;
  const ids = [randomUUID(), randomUUID()] as const;
  const keys = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ] as const;
  t.after(async () => {
    try {
      await database.pool.query(
        "delete from milo.chat_mandate_receipts where request_id = any($1::uuid[])",
        [keys]
      );
      await database.pool.query(
        "delete from milo.investment_mandates where id = any($1::uuid[])",
        [ids]
      );
    } finally {
      await database.close();
    }
  });
  await migrateTestDatabase(database);
  await repo.create({
    ...issuer,
    requestId: ids[0],
    cadence: "daily",
    question: "经营现金流是否变化？",
  });
  const change = (
    key: string,
    action: "pause" | "resume" | "stop",
    target: typeof issuer | { id: string } = issuer
  ) => changeChatMandate(database.db, key, target, action);
  const concurrent = await Promise.all([
    change(keys[0], "pause"),
    change(keys[0], "pause"),
  ]);
  assert.deepEqual(concurrent.map((r) => r.outcome).sort(), [
    "already_applied",
    "changed",
  ]);
  assert.equal((await repo.change(ids[0], "resume"))?.status, "active");
  const replay = await change(keys[0], "pause");
  assert.equal(replay.outcome, "already_applied");
  assert.equal("mandate" in replay && replay.mandate?.status, "active");
  assert.equal((await change(keys[0], "stop")).outcome, "conflict");
  await repo.create({
    ...issuer,
    requestId: ids[1],
    cadence: "weekly",
    question: "核对净利润。",
  });
  const ambiguous = await change(keys[1], "stop");
  assert.equal(ambiguous.outcome, "ambiguous");
  assert.equal("candidates" in ambiguous && ambiguous.candidates?.length, 2);
  assert.equal(
    (await change(keys[2], "stop", { id: ids[1] })).outcome,
    "changed"
  );
  assert.equal((await change(keys[1], "stop")).outcome, "ambiguous");
  assert.equal(
    (await change(keys[3], "resume", { id: ids[1] })).outcome,
    "stopped"
  );
  assert.equal((await change(keys[4], "stop")).outcome, "changed");
  assert.equal(
    (await repo.list()).find((m) => m.id === ids[0])?.status,
    "stopped"
  );
});

test("a first thesis and its watch are atomic, replayable and fenced against mismatched evidence", {
  skip: !connectionString,
}, async (t) => {
  assert.ok(connectionString);
  const database = createDatabase({ connectionString });
  const repo = createMandateRepository(database.db);
  const id = randomUUID();
  const conflict = randomUUID();
  t.after(async () => {
    try {
      await database.db
        .delete(mandates)
        .where(inArray(mandates.id, [id, conflict]));
      await database.db
        .delete(issuerThesisRevisions)
        .where(inArray(issuerThesisRevisions.id, [id, conflict]));
    } finally {
      await database.close();
    }
  });
  await migrateTestDatabase(database);
  const draft = {
    requestId: id,
    source: "sec",
    issuerId: "0000000127",
    cadence: "weekly",
    watchMetric: "revenue",
    question: "观察毛利率",
    initialRationale: "长期需求稳定",
  } as const;
  const saved = await repo.create(draft);
  assert.equal(saved.watchMetric, "revenue");
  assert.deepEqual(await repo.create(draft), saved);
  await assert.rejects(
    repo.create({ ...draft, watchMetric: "grossMargin" }),
    MandateConflictError
  );
  await assert.rejects(
    repo.create({ ...draft, initialRationale: "改写" }),
    MandateConflictError
  );
  await assert.rejects(repo.create({ ...draft, requestId: conflict }), {
    code: "thesis_conflict",
  });
  assert.ok(!(await repo.list()).some((row) => row.id === conflict));
  const claim = await repo.claimDue(["sec"]);
  assert.ok(claim && claim.id === id);
  assert.equal(claim.watchMetric, "revenue");
  const report = {
    accession: "0000000127-26-000001",
    title: "Fixture",
    form: "10-K",
    filedOn: "2026-03-01",
    url: "https://www.sec.gov/Archives/edgar/data/127/000000012726000001/report.htm",
    summary: "Fixture summary",
  };
  await assert.rejects(repo.completeCheck(id, claim.lease, [report]));
  const watch = {
    metric: "revenue",
    outcome: "triggered",
    evidence: "Fixture annual comparison",
  } as const;
  assert.ok(await repo.completeCheck(id, claim.lease, [{ ...report, watch }]));
  const item = (await repo.list()).find((r) => r.id === id)?.findings[0];
  assert.equal(item?.thesisAtReview?.rationale, draft.initialRationale);
  assert.deepEqual(item?.watch, watch);
});
