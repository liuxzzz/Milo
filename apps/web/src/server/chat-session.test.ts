import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { chatBodyLimit, chatRequestSchema } from "@milo/contracts";
import {
  type ChatTurn,
  chatPayload,
  retainTurns,
} from "../components/assistant-ui/chat-session";

function question(
  questionText: string,
  answer: string | null = null
): ChatTurn {
  return { id: randomUUID(), question: questionText, answer };
}

test("chat requests include answered turns in order and skip unanswered requests", () => {
  const complete = question("这家公司是谁？", "台积电。");
  const latest = question("它的库存呢？");
  const { body, shortened } = chatPayload([
    complete,
    question("已停止的提问"),
    latest,
  ]);
  assert.equal(shortened, false);
  assert.deepEqual(chatRequestSchema.parse(JSON.parse(body)).messages, [
    { role: "user", content: complete.question },
    { role: "assistant", content: complete.answer },
    { role: "user", content: latest.question },
  ]);
});

test("long Chinese transcripts fit UTF-8 transport and turn limits while preserving recent context", () => {
  const turns = Array.from({ length: 50 }, (_, i) =>
    question(`第${i}轮${"问".repeat(2100)}`, `回答${i}${"答".repeat(8000)}`)
  );
  const latest = question("那上季呢？");
  const saved = retainTurns([...turns, latest]);
  const { body, shortened } = chatPayload(saved);
  assert.ok(shortened && Buffer.byteLength(body, "utf8") <= chatBodyLimit);
  const { messages } = chatRequestSchema.parse(JSON.parse(body));
  assert.ok(messages.length >= 3 && messages.length <= 24);
  assert.equal(messages.at(-1)?.content, latest.question);
  assert.ok(messages.at(-2)?.content.startsWith("回答49"));
  assert.ok(saved.length <= 48 && JSON.stringify(saved).length <= 192_000);
  assert.equal(saved.at(-1), latest);
  assert.deepEqual(chatPayload(saved), chatPayload([...turns, latest]));
});

test("proactive updates are assistant-only; a retry keeps its exact disclosure and pending draft", () => {
  const filing = {
    mandateId: randomUUID(),
    accession: "smic-2026q3-47def3df22eaaa2b",
  };
  const draftId = randomUUID();
  const notice = { ...question("", "公告内容"), announcement: true, filing };
  const current = {
    ...question("确认保存"),
    filing,
    confirmingDraftId: draftId,
  };
  const { body } = chatPayload([notice, current]);
  assert.deepEqual(chatRequestSchema.parse(JSON.parse(body)), {
    filing,
    draftId,
    turnsSinceFiling: 0,
    messages: [{ role: "user", content: "确认保存" }],
  });
});

test("a company named after a delivery stays newer than that filing when chat history is trimmed", () => {
  const filing = {
    mandateId: randomUUID(),
    accession: "smic-2026q3-47def3df22eaaa2b",
  };
  const notice = { ...question("", "委托更新"), announcement: true, filing };
  const latest = { ...question("我现在更关注毛利率"), filing };
  const apple = question("接下来聊苹果 AAPL", "好");
  const payload = (turns: ChatTurn[]) =>
    chatRequestSchema.parse(JSON.parse(chatPayload(turns).body));
  assert.equal(payload([apple, notice, latest]).turnsSinceFiling, 0);
  assert.equal(
    payload([notice, apple, question("未答"), latest]).turnsSinceFiling,
    1
  );
  const many = Array.from({ length: 20 }, () => apple);
  const clipped = payload([notice, ...many, latest]);
  assert.equal(clipped.turnsSinceFiling, 11);
  assert.equal(clipped.messages.length, 23);
  assert.ok(
    !chatRequestSchema.safeParse({ ...clipped, turnsSinceFiling: 12 }).success
  );
});
