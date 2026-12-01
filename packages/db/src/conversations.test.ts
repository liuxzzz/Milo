import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { inArray } from "drizzle-orm";
import {
  beginConversationReply,
  ConversationError,
  createConversation,
  createDatabase,
  finishConversationReply,
  readConversation,
} from "./index.js";
import { conversations } from "./schema.js";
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
