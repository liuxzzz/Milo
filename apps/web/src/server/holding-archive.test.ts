import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  chatRequestSchema,
  chatResponseSchema,
  conversationTurnSchema,
  holdingFilingsSchema,
} from "@milo/contracts";
import {
  allocationMode,
  historyLabel,
} from "../components/assistant-ui/history-ui";
import { chatPayload } from "../lib/chat-context";

const importedAt = "2026-12-02T00:00:00.000Z";
const issuer = { source: "sec", issuerId: "0001045810" };
const pageIds = [randomUUID(), randomUUID()];
const [head, mandateId] = pageIds;
const position = {
  number: 2,
  mandateId,
  first: "0001045810-26-000001",
  offset: 0,
  total: 4,
};
const review = {
  kind: "holding-filings",
  importedAt,
  issuers: [issuer],
  selected: 1,
  offset: 0,
  head,
  pageIds,
  archive: position,
};

function entry(n: number, collectedAt: string | null) {
  const accession = `0001045810-26-00000${n}`;
  return {
    collectedAt,
    finding: {
      accession,
      form: "10-Q",
      filedOn: n === 4 ? "2026-08-26" : "2026-11-26",
      title: "合成测试",
      url: `https://www.sec.gov/Archives/edgar/data/1045810/${accession.replaceAll("-", "")}/fixture.htm`,
      summary: "测试摘要",
      questionAtReview: "当时的私人问题",
      latestDecision: null,
    },
  };
}
const latest = entry(1, "2026-11-26T03:59:01.002Z");
const earlier = entry(2, "2026-11-26T03:59:01.001Z");
const unknown = entry(3, null);
const old = entry(4, importedAt);
const archive = {
  ...position,
  entries: [latest, earlier, unknown],
  question: "修订后的私人问题",
};
const holdingFilings = {
  importedAt,
  items: [
    {
      issuer,
      symbols: ["NVDA"],
      count: 1,
      active: 1,
      paused: 1,
      stopped: 0,
      pending: 1,
      latestOn: latest.finding.filedOn,
    },
  ],
  unmatched: 0,
  incomplete: 0,
  funds: 0,
  selected: 1,
  secConfigured: true,
  archive,
};
const response = { text: "本机归档", review, holdingFilings };

test("archive order uses publication day before collection time and accession", () => {
  chatResponseSchema.parse(response);
  const last = { ...position, offset: 3 };
  chatResponseSchema.parse({
    ...response,
    review: { ...review, archive: last },
    holdingFilings: {
      ...holdingFilings,
      archive: { ...archive, ...last, entries: [old] },
    },
  });
  for (const change of [
    { entries: [latest, unknown, earlier] },
    { entries: [latest, old, unknown] },
    { first: earlier.finding.accession, entries: [earlier, latest, unknown] },
    { entries: [latest, earlier, earlier] },
    { entries: [latest, earlier] },
    { offset: 3, entries: [latest] },
    { offset: 3, entries: [old, unknown] },
    { offset: 3, first: "smic-2026q3-1111111111111111", entries: [old] },
    { number: 3 },
  ]) {
    assert.equal(
      holdingFilingsSchema.safeParse({
        ...holdingFilings,
        archive: { ...archive, ...change },
      }).success,
      false
    );
  }
});

test("archive evidence and prior judgments must both belong to the selected issuer", () => {
  const url = old.finding.url.replace("/1045810/", "/320193/");
  const priorDecision = {
    decisionId: randomUUID(),
    createdAt: importedAt,
    assessment: "revisit",
    note: "此前判断",
    accession: old.finding.accession,
    filedOn: old.finding.filedOn,
    title: old.finding.title,
    url,
  };
  for (const change of [
    { priorDecision },
    { url: latest.finding.url.replace("/1045810/", "/320193/") },
    { url: old.finding.url },
  ]) {
    const first = { ...latest, finding: { ...latest.finding, ...change } };
    assert.equal(
      holdingFilingsSchema.safeParse({
        ...holdingFilings,
        archive: { ...archive, entries: [first, earlier, unknown] },
      }).success,
      false
    );
  }
});

test("the saved archive must match the original page, selected mandate and latest filing", () => {
  for (const change of [
    { pageIds: undefined },
    { pageIds: [...pageIds, randomUUID()] },
    { pageIds: [head, randomUUID()] },
    { head: randomUUID() },
    { offset: 3 },
    { archive: undefined },
    { archive: { ...position, number: 1, mandateId: head } },
    { archive: { ...position, first: earlier.finding.accession } },
    { archive: { ...position, offset: 3 } },
    { archive: { ...position, total: 5 } },
  ]) {
    assert.equal(
      chatResponseSchema.safeParse({
        ...response,
        review: { ...review, ...change },
      }).success,
      false
    );
  }
});

test("only a local filing follow-up receives the archive cursor, never its contents", () => {
  const local = { local: true, allocation: true } as const;
  const turn = conversationTurnSchema.parse({
    ...local,
    id: randomUUID(),
    question: "第2项委托的历史披露",
    answer: response.text,
    review,
    holdingFilings,
  });
  assert.equal(
    historyLabel(allocationMode, turn.review),
    "历史披露 · 第 2 项委托"
  );
  const question = "下一页";
  const messages = [{ role: "user", content: question }];
  const payload = (mode: typeof local | { holdingsOnly?: true }) =>
    chatRequestSchema.parse(
      JSON.parse(
        chatPayload([
          turn,
          { ...mode, question, answer: null, id: randomUUID() },
        ]).body
      )
    );
  assert.deepEqual(payload(local), { ...local, review, messages });
  assert.deepEqual(payload({ holdingsOnly: true }), {
    holdingsOnly: true,
    messages,
  });
  assert.deepEqual(payload({}), { messages });
  assert.equal(
    chatRequestSchema.safeParse({ review, messages }).success,
    false
  );
});
