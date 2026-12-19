import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { eq, inArray } from "drizzle-orm";
import {
  beginConversationReply,
  ConversationError,
  createConversation,
  createDatabase,
  deliverConversationFiling,
  finishConversationReply,
  readConversation,
} from "./index.js";
import {
  conversations,
  conversationTurns,
  mandateFindings,
  mandates,
} from "./schema.js";
import { migrateTestDatabase } from "./test-migrations.js";

const connectionString = process.env.MILO_TEST_DATABASE_URL;
test("independent conversations persist, reject stale sends and replay a completed request once", {
  skip: !connectionString,
}, async (t) => {
  assert.ok(connectionString);
  const database = createDatabase({ connectionString });
  const { db } = database;
  const a = randomUUID(),
    b = randomUUID();
  t.after(async () => {
    try {
      await db.delete(conversations).where(inArray(conversations.id, [a, b]));
    } finally {
      await database.close();
    }
  });
  await migrateTestDatabase(database);
  const legacy = { id: randomUUID(), question: "研究苹果", answer: "历史回答" };
  await createConversation(db, a, [legacy]);
  await createConversation(db, a, [legacy]);
  await createConversation(db, b);
  const input = {
    id: randomUUID(),
    question: "继续这个主题",
    after: legacy.id,
  };
  const first = await beginConversationReply(db, a, input);
  assert.ok(first.attempt);
  assert.deepEqual(
    first.turns.map((turn) => turn.question),
    [legacy.question, input.question]
  );
  await assert.rejects(beginConversationReply(db, a, input), ConversationError);
  const other = await beginConversationReply(db, b, {
    id: randomUUID(),
    question: "查看我的委托",
    after: null,
  });
  assert.ok(other.attempt && other.turns[0]);
  assert.equal(other.turns.length, 1);
  await finishConversationReply(db, b, other.attempt, other.turns[0], {
    text: "委托列表",
  });
  const pending = first.turns.at(-1);
  assert.ok(pending);
  await finishConversationReply(db, a, first.attempt, pending);
  const retry = await beginConversationReply(db, a, input);
  assert.ok(retry.attempt);
  await finishConversationReply(db, a, retry.attempt, pending, {
    text: "完成",
  });
  const duplicate = await beginConversationReply(db, a, input);
  assert.equal(duplicate.saved?.answer, "完成");
  await assert.rejects(beginConversationReply(db, b, input), ConversationError);
  await assert.rejects(
    beginConversationReply(db, a, { ...input, id: randomUUID() }),
    ConversationError
  );
  const restored = await readConversation(db, a);
  assert.equal(restored.conversation.title, "研究苹果");
  assert.deepEqual(
    restored.turns.map((turn) => turn.answer),
    ["历史回答", "完成"]
  );
  assert.equal(
    (await readConversation(db, b)).conversation.title,
    "查看我的委托"
  );
});

test("holdings replies preserve their mode and cannot inherit or confirm research drafts", {
  skip: !connectionString,
}, async (t) => {
  assert.ok(connectionString);
  const database = createDatabase({ connectionString });
  const { db } = database;
  const id = randomUUID();
  t.after(async () => {
    try {
      await db.delete(conversations).where(eq(conversations.id, id));
    } finally {
      await database.close();
    }
  });
  await migrateTestDatabase(database);
  const draftId = randomUUID();
  const filing = {
    mandateId: randomUUID(),
    accession: "smic-2026q3-47def3df22eaaa2b",
  };
  const localId = randomUUID();
  await createConversation(db, id, [
    {
      id: randomUUID(),
      question: "",
      answer: "委托公告",
      announcement: true,
      filing,
    },
    { id: randomUUID(), question: "记录研究判断", answer: "草稿", draftId },
    { id: localId, question: "复盘", answer: "本机回答", local: true },
  ]);
  const input = { id: randomUUID(), question: "持仓市值", after: localId };
  const holdings = { ...input, holdingsOnly: true as const };
  await assert.rejects(
    beginConversationReply(db, id, { ...holdings, local: true }),
    ConversationError
  );
  const started = await beginConversationReply(db, id, holdings);
  assert.ok(started.attempt);
  const pending = started.turns.at(-1);
  assert.ok(pending);
  assert.deepEqual(pending, {
    id: input.id,
    question: input.question,
    answer: null,
    holdingsOnly: true,
  });
  await finishConversationReply(db, id, started.attempt, pending, {
    text: "持仓回答",
    draftId: randomUUID(),
    charts: [],
    review: { kind: "portfolio", importedAt: "2026-10-23T08:45:00Z" },
  });
  const expected = { ...pending, answer: "持仓回答" };
  assert.deepEqual((await readConversation(db, id)).turns.at(-1), expected);
  assert.deepEqual(
    (await beginConversationReply(db, id, holdings)).saved,
    expected
  );
  await assert.rejects(
    beginConversationReply(db, id, input),
    ConversationError
  );
  await assert.rejects(
    beginConversationReply(db, id, { ...input, local: true }),
    ConversationError
  );
  const research = await beginConversationReply(db, id, {
    id: randomUUID(),
    question: "确认研究草稿",
    after: input.id,
  });
  assert.ok(research.attempt);
  assert.equal(research.turns.at(-1)?.confirmingDraftId, draftId);
  assert.deepEqual(research.turns.at(-1)?.filing, filing);
});

test("a newer finding in another conversation cannot take precedence over the originating mandate", {
  skip: !connectionString,
}, async () => {
  assert.ok(connectionString);
  const database = createDatabase({ connectionString });
  try {
    await migrateTestDatabase(database);
    await database.db.transaction(async (tx) => {
      const sample = () => ({
        conversationId: randomUUID(),
        mandateId: randomUUID(),
      });
      const first = sample();
      const rows = [first, sample()];
      const owners = rows.map((row) => row.conversationId);
      const tasks = rows.map((row) => row.mandateId);
      await tx.insert(conversations).values(owners.map((id) => ({ id })));
      const question = "按周跟踪经营现金流";
      const evidence = {
        source: "smic" as const,
        accession: "smic-2026q3-1111111111111111",
        form: "季度业绩公告",
        filedOn: "2026-11-12",
        title: "合成公告",
        url: "https://smic.cdn.shwebspace.com/uploads/example/report.pdf",
        summary: "合成摘要",
      };
      await tx.insert(conversationTurns).values(
        rows.map(({ mandateId, conversationId }) => ({
          id: mandateId,
          conversationId,
          turn: { id: mandateId, question, answer: "已记录" },
        }))
      );
      await tx.insert(mandates).values(
        tasks.map((id) => ({
          id,
          issuerId: "688981",
          source: "smic" as const,
          question,
          cadence: "weekly" as const,
        }))
      );
      await tx.insert(mandateFindings).values(
        tasks.map((mandateId, index) => ({
          mandateId,
          accession: evidence.accession,
          filedOn: evidence.filedOn,
          collectedAt: new Date(Date.UTC(2400, index, 1)),
          questionAtReview: question,
          evidence,
        }))
      );
      const formId = randomUUID();
      await tx.insert(mandates).values({
        id: formId,
        issuerId: "688981",
        source: "smic",
        question,
        cadence: "weekly",
      });
      await tx.insert(mandateFindings).values({
        mandateId: formId,
        accession: evidence.accession,
        filedOn: evidence.filedOn,
        collectedAt: new Date(Date.UTC(2500, 1, 1)),
        questionAtReview: question,
        evidence,
      });
      tasks.push(formId);
      const delivered = await deliverConversationFiling(
        tx,
        first.conversationId,
        (entry) => entry.filing.summary
      );
      assert.equal(delivered?.filing?.mandateId, first.mandateId);
      const [finding] = await tx
        .select({
          announced: mandateFindings.announcedInChat,
          isRead: mandateFindings.isRead,
        })
        .from(mandateFindings)
        .where(eq(mandateFindings.mandateId, first.mandateId));
      assert.deepEqual(finding, { announced: true, isRead: false });
      await tx.delete(mandates).where(inArray(mandates.id, tasks));
      await tx.delete(conversations).where(inArray(conversations.id, owners));
    });
  } finally {
    await database.close();
  }
});
