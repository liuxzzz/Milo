import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { checkNextMandate } from "./mandate-worker.js";

test("the worker passes only the confirmed question, disclosure date and saved evidence to follow-up research", async () => {
  const evidence = {
    summary: "Public filing metrics",
    followUpSummary: "Earlier quarterly comparison",
  };
  const reviewContext = {
    decisionId: "decision",
    createdAt: "2025-05-16T10:00:00.000Z",
    assessment: "keep" as const,
    note: "Owner-only reasoning",
    followUpQuestion: "这个指标怎么样？",
    accession: "filing",
    filedOn: "2025-05-15",
    title: "Issuer report",
    url: "https://www.sec.gov/",
  };
  const done = await checkNextMandate(
    {
      claimDue: () =>
        Promise.resolve({
          id: "mandate",
          source: "sec" as const,
          issuerId: "0000000123",
          cik: "0000000123",
          question: "营收同比怎样？",
          watchMetric: "grossMargin" as const,
          cadence: "weekly" as const,
          latestAccession: "filing",
          lease: randomUUID(),
          investmentProfile: null,
          reviewContext,
          priorFilingEvidence: evidence,
        }),
      completeCheck: () => Promise.resolve(true),
      failCheck: () => {
        throw new Error("Unexpected failure");
      },
    },
    (input) => {
      assert.equal(input.watchMetric, "grossMargin");
      assert.deepEqual(input.followUp, {
        question: reviewContext.followUpQuestion,
        afterFiledOn: reviewContext.filedOn,
        evidence,
      });
      assert.ok(!JSON.stringify(input).includes(reviewContext.note));
      return Promise.resolve({ findings: [], hasMore: false });
    },
    ["sec"],
    new AbortController().signal
  );
  assert.equal(done, true);
});
