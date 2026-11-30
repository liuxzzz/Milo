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
