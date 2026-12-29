import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type ConversationTurn,
  chatRequestSchema,
  conversationTurnSchema,
  type InvestigationScope,
  investigationActions,
} from "@milo/contracts";
import { historyLabel } from "../components/assistant-ui/history-ui";
import { bindInvestigation } from "../components/assistant-ui/investigation-ui";
import { chatPayload } from "../lib/chat-context";

const month = "2026-12";
const revision = randomUUID();
const scope: InvestigationScope = {
  kind: "investigation",
  month,
  revision,
  profileRevision: randomUUID(),
  period: {
    start: "2026-11-01",
    end: "2026-12-20",
    versions: [randomUUID(), revision],
  },
  count: 4,
  offset: 0,
  objective: "loss",
  page: [1, 2, 3].map((account) => ({
    account,
    evidence: ["trades", "curve"],
    steps: ["trades", "curve"],
  })),
  activity: ["behavior", "rules"],
};
function saved(): ConversationTurn {
  return conversationTurnSchema.parse({
    id: randomUUID(),
    local: true,
    historyMonth: month,
    question: "综合复盘",
    answer: "本机结果",
    review: scope,
  });
}
test("a cross-month investigation retains the selected chat month above its report", () => {
  assert.equal(historyLabel(month, scope), "所选月 2026-12");
});

test("only visible, local, complete review evidence can enqueue another turn", () => {
  const last = saved();
  const queue: string[] = [];
  const submit = (request: { question: string }, after: string) => {
    assert.equal(after, last.id);
    queue.push(request.question);
  };
  const active = bindInvestigation([last], month, false, submit);
  assert.ok(active?.scope);
  const allowed = investigationActions(scope).map((a) => a.question);
  for (const q of [
    ...allowed,
    "上一页",
    "下一页",
    "复盘依据 · 账户4的交易时间线",
    "核对其他范围",
  ]) {
    active.ask(q);
  }
  assert.deepEqual(queue, [...allowed, "下一页"]);
  assert.equal(bindInvestigation([last], month, true, submit), undefined);
  assert.equal(bindInvestigation([last], "2026-11", false, submit), undefined);
  assert.equal(
    bindInvestigation([{ ...last, answer: null }], month, false, submit),
    undefined
  );
  assert.equal(
    bindInvestigation([{ ...last, local: undefined }], month, false, submit),
    undefined
  );
});
test("explicit returns preserve versions after a drill, and never jump across a ledger switch", () => {
  const first = saved();
  const drill: ConversationTurn = {
    ...saved(),
    question: "账户1的收益归因",
    review: {
      kind: "ths",
      view: "contribution",
      account: 1,
      month,
      revision,
      period: scope.period,
    },
  };
  const next = {
    ...saved(),
    review: undefined,
    answer: null,
    question: "返回综合复盘",
  };
  const body = (...turns: ConversationTurn[]) =>
    chatRequestSchema.parse(JSON.parse(chatPayload([...turns, next]).body));
  const queued: string[] = [];
  const action = bindInvestigation(
    [first, drill],
    month,
    false,
    (request, after) => {
      assert.equal(after, drill.id);
      queued.push(request.question);
    }
  );
  action?.ask("账户2");
  action?.ask(next.question);
  assert.deepEqual(queued, [next.question]);
  assert.deepEqual(body(first, drill).review, scope);
  assert.equal(
    body(first, { ...drill, historyMonth: "2026-11" }, drill).review,
    undefined
  );
  assert.equal(
    body(first, { ...drill, answer: null }, drill).review,
    undefined
  );
  assert.equal(
    body(first, ...Array.from({ length: 48 }, () => drill)).review,
    undefined
  );
  const remote = {
    id: randomUUID(),
    question: "新问题",
    answer: null,
    holdingsOnly: true as const,
  };
  const context = chatPayload([first, drill, remote]);
  assert.deepEqual(chatRequestSchema.parse(JSON.parse(context.body)).messages, [
    { role: "user", content: "新问题" },
  ]);
});
