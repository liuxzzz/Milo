import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { ConversationTurn as ChatTurn } from "@milo/contracts";
import {
  chatBodyLimit,
  chatRequestSchema,
  conversationMessageSchema,
  conversationTurnSchema,
} from "@milo/contracts";
import { chatPayload } from "../lib/chat-context";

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
  const saved = [...turns.slice(-47), latest];
  const { body, shortened } = chatPayload(saved);
  assert.ok(shortened && Buffer.byteLength(body, "utf8") <= chatBodyLimit);
  const { messages } = chatRequestSchema.parse(JSON.parse(body));
  assert.ok(messages.length >= 3 && messages.length <= 24);
  assert.equal(messages.at(-1)?.content, latest.question);
  assert.ok(messages.at(-2)?.content.startsWith("回答49"));
  assert.equal(saved.at(-1), latest);
  assert.deepEqual(chatPayload(saved), chatPayload([...turns, latest]));
});

test("proactive updates are assistant-only; a retry keeps its exact disclosure and pending draft", () => {
  const filing = {
    mandateId: randomUUID(),
    accession: "smic-2026q3-47def3df22eaaa2b",
  };
  const draftId = randomUUID();
  const notice: ChatTurn = {
    ...question("", "公告内容"),
    announcement: true,
    filing,
  };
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
  const notice: ChatTurn = {
    ...question("", "委托更新"),
    announcement: true,
    filing,
  };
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

test("a local review hands on a structured scope, never its transcript or a cloud draft", () => {
  const review = {
    kind: "journal" as const,
    revision: randomUUID(),
    tradeId: "T03",
    account: "private-account",
    start: "2026-10-01",
    end: "2026-10-30",
    view: "summary" as const,
  };
  const cloud = question("public question", "public answer");
  const local = {
    ...question("private question", "private answer"),
    local: true as const,
    review,
  };
  const localTurn = {
    ...question("follow up"),
    local: true as const,
    confirmingDraftId: randomUUID(),
  };
  const next = chatRequestSchema.parse(
    JSON.parse(chatPayload([cloud, local, localTurn]).body)
  );
  assert.deepEqual(next, {
    local: true,
    review,
    messages: [{ role: "user", content: "follow up" }],
  });
  const remote = chatPayload([cloud, local, question("research")]).body;
  assert.ok(
    !(remote.includes("private") || remote.includes("T03")) &&
      remote.includes("public answer")
  );
  assert.equal(
    chatRequestSchema.safeParse({ ...next, local: undefined }).success,
    false
  );
});

test("holdings, local reviews and legacy research retain separate follow-up context", () => {
  const filing = {
    mandateId: randomUUID(),
    accession: "smic-2026q3-47def3df22eaaa2b",
  };
  const draftId = randomUUID();
  const review = {
    kind: "portfolio" as const,
    importedAt: "2026-10-23T08:45:00Z",
    account: "local-only-account",
  };
  const history: ChatTurn[] = [
    { ...question("研究问题", "研究回答"), draftId },
    { ...question("", "公告"), announcement: true, filing },
    { ...question("复盘问题", "复盘回答"), local: true, review },
    { ...question("持仓问题", "持仓回答"), holdingsOnly: true },
    { ...question("已中断"), holdingsOnly: true },
  ];
  const payload = (current: ChatTurn) =>
    chatRequestSchema.parse(
      JSON.parse(chatPayload([...history, current]).body)
    );
  const latest = question("继续");
  const followUp = { role: "user", content: latest.question };
  assert.deepEqual(
    payload({
      ...latest,
      holdingsOnly: true,
      filing,
      confirmingDraftId: draftId,
    }),
    {
      holdingsOnly: true,
      messages: [
        { role: "user", content: "持仓问题" },
        { role: "assistant", content: "持仓回答" },
        followUp,
      ],
    }
  );
  assert.deepEqual(payload(latest), {
    messages: [
      { role: "user", content: "研究问题" },
      { role: "assistant", content: "研究回答" },
      followUp,
    ],
  });
  assert.deepEqual(payload({ ...latest, local: true }), {
    local: true,
    review,
    messages: [followUp],
  });
});

test("holdings-only requests and persisted turns reject mixed modes and capabilities", () => {
  const turn = question("当前持仓");
  const message = {
    id: turn.id,
    question: turn.question,
    after: null,
    holdingsOnly: true,
  };
  assert.ok(conversationTurnSchema.safeParse(turn).success);
  assert.ok(conversationMessageSchema.safeParse(message).success);
  assert.ok(
    !conversationMessageSchema.safeParse({ ...message, local: true }).success
  );
  const request = {
    holdingsOnly: true,
    messages: [{ role: "user", content: turn.question }],
  };
  for (const extra of [
    { local: true },
    {
      filing: {
        mandateId: randomUUID(),
        accession: "smic-2026q3-47def3df22eaaa2b",
      },
    },
    { draftId: randomUUID() },
    { review: { kind: "portfolio", importedAt: "2026-10-23T08:45:00Z" } },
  ]) {
    assert.ok(!chatRequestSchema.safeParse({ ...request, ...extra }).success);
    assert.ok(
      !conversationTurnSchema.safeParse({
        ...turn,
        holdingsOnly: true,
        ...extra,
      }).success
    );
  }
  assert.ok(
    !chatRequestSchema.safeParse({ ...request, turnsSinceFiling: 0 }).success
  );
  for (const extra of [{ confirmingDraftId: randomUUID() }, { charts: [] }]) {
    assert.ok(
      !conversationTurnSchema.safeParse({
        ...turn,
        holdingsOnly: true,
        ...extra,
      }).success
    );
  }
});
