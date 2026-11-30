import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  filingDecisionTimelineSchema,
  mandateListSchema,
  mandateQuestionHeaders,
  mandateSchema,
  patchMandateSchema,
} from "@milo/contracts";
import { MandateConflictError } from "@milo/db";
import { PATCH } from "../app/api/mandates/[id]/route";
import { mandateJson } from "./mandate-response";
import { mandateErrorResponse } from "./services/mandates";

const id = randomUUID();
const original = "毛利率环比有变化吗？";
const next = "营业收入同比有变化吗？";
const revision = {
  action: "revise-question",
  requestId: randomUUID(),
  expectedQuestionRevision: 1,
  question: next,
};
const filing = {
  accession: "0000000123-25-000001",
  title: "Fixture · 10-Q",
  form: "10-Q",
  filedOn: "2025-06-30",
  url: "https://www.sec.gov/Archives/edgar/data/123/000000012325000001/report.htm",
  summary: "Published evidence",
};
const timestamp = "2025-07-01T00:00:00.000Z";
const mandate = {
  id,
  source: "sec",
  issuerId: "0000000123",
  cik: "0000000123",
  question: next,
  cadence: "daily",
  status: "active",
  createdAt: timestamp,
  checkedAt: null,
  nextCheckAt: null,
  lastCheckFailed: false,
  findings: [filing],
};
const decision = {
  id: randomUUID(),
  assessment: "keep",
  note: "",
  createdAt: timestamp,
};
const historic = { ...filing, questionAtReview: original };

test("the PATCH contract accepts existing lifecycle actions and requires a complete question revision", () => {
  for (const action of ["pause", "resume", "stop"]) {
    assert.deepEqual(patchMandateSchema.parse({ action }), { action });
  }
  assert.deepEqual(
    patchMandateSchema.parse({ ...revision, question: `  ${next}  ` }),
    revision
  );
  for (const invalid of [
    { ...revision, expectedQuestionRevision: 0 },
    { ...revision, expectedQuestionRevision: 1.5 },
    { ...revision, expectedQuestionRevision: "1" },
    { ...revision, requestId: "invalid" },
    { ...revision, question: " " },
    { ...revision, question: "x".repeat(2001) },
    { ...revision, question: "x\u0000y" },
    { ...revision, action: "pause" },
    { action: "revise-question", question: next },
  ]) {
    assert.equal(patchMandateSchema.safeParse(invalid).success, false);
  }
});

test("mandate and decision timeline responses preserve historical questions and accept an older response without one", () => {
  assert.equal(mandateSchema.parse(mandate).questionRevision, 1);
  assert.equal(
    mandateSchema.parse(mandate).findings[0]?.questionAtReview,
    undefined
  );
  const updated = mandateSchema.parse({
    ...mandate,
    questionRevision: 2,
    findings: [historic],
  });
  assert.equal(updated.questionRevision, 2);
  assert.equal(updated.findings[0]?.questionAtReview, original);
  const timeline = filingDecisionTimelineSchema.parse({
    entries: [
      { decision, filing: historic },
      { decision, filing },
      { decision, filing: { ...filing, questionAtReview: null } },
    ],
    nextCursor: null,
  });
  assert.deepEqual(
    timeline.entries.map((e) => e.filing.questionAtReview),
    [original, undefined, null]
  );
});

test("mandate and judgment endpoints negotiate strict filing responses for pages opened before the upgrade", async () => {
  const url = "http://localhost:3000/api/mandates";
  const current = mandateSchema.parse({
    ...mandate,
    questionRevision: 2,
    findings: [historic],
  });
  const legacy = {
    ...mandate,
    reviewContext: null,
    findings: [
      {
        ...filing,
        thesisAtReview: null,
        priorDecision: null,
        followUpSummary: null,
        latestDecision: null,
      },
    ],
  };
  const list = mandateListSchema.parse({
    mandates: [current],
    enabledSources: ["smic"],
    workerConfigured: false,
  });
  const timeline = filingDecisionTimelineSchema.parse({
    entries: [{ decision, filing: historic }],
    nextCursor: "42",
  });
  const legacyTimeline = {
    entries: [
      {
        decision: { ...decision, followUpQuestion: "" },
        filing: {
          ...filing,
          thesisAtReview: null,
          priorDecision: null,
          followUpSummary: null,
        },
      },
    ],
    nextCursor: "42",
  };
  await Promise.all(
    [new Headers(), new Headers({ "X-Milo-Question-History": "0" })].map(
      async (headers) => {
        const request = new Request(url, { headers });
        assert.deepEqual(await mandateJson(request, list).json(), {
          ...list,
          mandates: [legacy],
        });
        const create = mandateJson(request, { mandate: current }, 201);
        assert.equal(create.status, 201);
        assert.equal(create.headers.get("vary"), "X-Milo-Question-History");
        assert.deepEqual(await create.json(), { mandate: legacy });
        assert.deepEqual(
          await mandateJson(request, { mandate: current }, 200, "pause").json(),
          { mandate: legacy }
        );
        assert.deepEqual(
          await mandateJson(request, timeline).json(),
          legacyTimeline
        );
        assert.deepEqual(
          await mandateJson(
            request,
            { mandate: current },
            200,
            "revise-question"
          ).json(),
          { mandate: current }
        );
      }
    )
  );
  const supported = new Request(url, { headers: mandateQuestionHeaders });
  await Promise.all(
    [list, { mandate: current }, timeline].map(async (payload) => {
      assert.deepEqual(await mandateJson(supported, payload).json(), payload);
    })
  );
});

test("question PATCH keeps owner authorization, rejects invalid payloads, and exposes storage conflicts as 409", async () => {
  const origin = "http://localhost:3000";
  const path = `${origin}/api/mandates/${id}`;
  const context = { params: Promise.resolve({ id }) };
  const make = (body: string, from = origin) =>
    new Request(path, {
      method: "PATCH",
      headers: {
        host: "localhost:3000",
        origin: from,
        "content-type": "application/json",
      },
      body,
    });
  const [forbidden, invalidJson, invalidRevision] = await Promise.all([
    PATCH(make(JSON.stringify(revision), "https://foreign.invalid"), context),
    PATCH(make("{"), context),
    PATCH(
      make(JSON.stringify({ ...revision, expectedQuestionRevision: 0 })),
      context
    ),
  ]);
  assert.equal(forbidden.status, 403);
  assert.equal(invalidJson.status, 400);
  assert.equal(invalidRevision.status, 400);
  await Promise.all(
    ["question_changed", "mandate_stopped"].map(async (code) => {
      const response = mandateErrorResponse(
        new MandateConflictError("请查看当前委托。", code)
      );
      assert.equal(response.status, 409);
      assert.deepEqual(await response.json(), {
        error: { code, message: "请查看当前委托。" },
      });
    })
  );
});
