import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type ConversationTurn,
  chatRequestSchema,
  conversationMessageSchema,
  type ThsMonthSummary,
} from "@milo/contracts";
import {
  chatScope,
  currentMonth,
  draftKey,
  historyLabel,
  sameScope,
  syncRequest,
  validMonth,
  visibleTurn,
} from "../components/assistant-ui/history-ui";
import { chatPayload } from "../lib/chat-context";

test("review month follows the Beijing calendar across a year boundary", () => {
  const last = currentMonth(new Date("2026-12-31T15:59:59Z"));
  const next = currentMonth(new Date("2026-12-31T16:00:00Z"));
  assert.equal(last, "2026-12");
  assert.equal(next, "2027-01");
  assert.ok(validMonth(last, next));
  assert.ok(validMonth(next, next));
  for (const value of ["2026-00", "2026-13", "2026-1", "", next]) {
    assert.equal(validMonth(value, last), false);
  }
});

test("review labels distinguish daily, range and paired records from the originating view", () => {
  const month = "2026-12";
  const revision = randomUUID();
  const base = { kind: "ths", month, revision } as const;
  const earlier = {
    start: "2026-12-01",
    end: "2026-12-04",
    versions: [revision],
  };
  const later = {
    start: "2026-12-07",
    end: "2026-12-11",
    versions: [revision],
  };
  const daily = {
    ...base,
    view: "contribution",
    period: { ...earlier, end: earlier.start },
  } as const;
  const range = { ...base, view: "positions", period: later } as const;
  const paired = {
    ...base,
    view: "comparison" as const,
    comparison: { earlier, later, filter: "gainToLoss" as const, choices: [1] },
  };
  const positions = {
    ...paired,
    comparison: { ...paired.comparison, snapshotAt: null },
  };
  assert.equal(historyLabel(month, undefined), "所选月 2026-12");
  assert.equal(
    historyLabel(month, { ...base, view: "trades" }),
    "所选月 2026-12"
  );
  assert.equal(historyLabel(month, daily), "单日归因");
  assert.equal(historyLabel(month, range), "区间仓位");
  assert.equal(historyLabel(month, paired), "两期盈亏");
  assert.equal(historyLabel(month, positions), "两期仓位");
  for (const [kind, topic] of [
    ["trades", "流水"],
    ["cleared", "清仓"],
  ] as const) {
    const windowRows = { kind, offset: 0, choices: [1], selected: 1 };
    assert.equal(historyLabel(month, { ...daily, windowRows }), `单日${topic}`);
    assert.equal(historyLabel(month, { ...range, windowRows }), `区间${topic}`);
    for (const origin of [paired, positions]) {
      const review = {
        ...origin,
        windowRows: { ...windowRows, side: "later" as const },
      };
      assert.equal(historyLabel(month, review), `两期${topic}`);
    }
  }
});

test("sync uses only the selected month's revision and preserves an empty history", () => {
  const saved: ThsMonthSummary = {
    month: "2026-10",
    revision: randomUUID(),
    through: "2026-10-31",
    importedAt: "2026-11-01T00:45:00Z",
    accountCount: 1,
    transactionCount: 0,
  };
  assert.deepEqual(syncRequest(saved.month), {
    month: saved.month,
    expectedRevision: null,
  });
  assert.deepEqual(syncRequest(saved.month, saved), {
    month: saved.month,
    expectedRevision: saved.revision,
  });
  assert.throws(() => syncRequest("2026-11", saved));
});

test("trend labels and R references retain their local chart context without forwarding it to holdings", () => {
  const month = "2026-12";
  const revision = randomUUID();
  const periods = [1, 8, 15].map((n) => {
    const start = `2026-12-${String(n).padStart(2, "0")}`;
    return { start, end: start, versions: [revision] };
  });
  const review: ConversationTurn["review"] = {
    kind: "ths",
    month,
    revision,
    view: "trend",
    trend: { periods, filters: ["dragging"], choices: [1] },
  };
  assert.equal(historyLabel(month, review), "多期盈亏 · 3 期");
  const previous: ConversationTurn = {
    ...chatScope(month),
    id: randomUUID(),
    question: "最近三周谁持续拖累收益？",
    answer: "R1 · 样例证券",
    review,
  };
  const next = (scope: string | null, question: string) =>
    chatRequestSchema.parse(
      JSON.parse(
        chatPayload([
          previous,
          { ...chatScope(scope), question, id: randomUUID(), answer: null },
        ]).body
      )
    );
  assert.deepEqual(next(month, "R1 第2期的交易流水").review, review);
  assert.deepEqual(next(null, "现在的持仓"), {
    holdingsOnly: true,
    messages: [{ role: "user", content: "现在的持仓" }],
  });
});

test("draft keys, outgoing requests and interrupted turns stay in their original mode and month", () => {
  const id = randomUUID();
  const scopes = [null, "2026-10", "2026-11"];
  assert.equal(draftKey(id, null), id);
  assert.equal(new Set(scopes.map((m) => draftKey(id, m))).size, 3);
  const base = { id, question: "查看记录", answer: null };
  assert.equal(visibleTurn(base), false);
  assert.equal(visibleTurn({ ...base, local: true }), false);
  for (const month of scopes) {
    const scope = chatScope(month);
    assert.deepEqual(
      scope,
      month ? { local: true, historyMonth: month } : { holdingsOnly: true }
    );
    conversationMessageSchema.parse({
      ...scope,
      id,
      after: null,
      question: base.question,
    });
    const turn = { ...base, ...scope };
    assert.ok(visibleTurn(turn));
    for (const selected of scopes) {
      assert.equal(sameScope(turn, selected), month === selected);
    }
  }
});

test("the shared timeline never forwards monthly data to holdings, CSV or a different month", () => {
  const monthly = (month: string): ConversationTurn => ({
    id: randomUUID(),
    question: "private question",
    answer: "private answer",
    ...chatScope(month),
    review: {
      kind: "ths",
      month,
      revision: randomUUID(),
      view: "trades",
      account: 2,
      offset: 6,
    },
  });
  const october = monthly("2026-10");
  const timeline = [
    october,
    {
      id: randomUUID(),
      question: "持仓",
      answer: "持仓回答",
      ...chatScope(null),
    },
    monthly("2026-11"),
  ];
  const ask = (
    mode: Pick<ConversationTurn, "local" | "historyMonth" | "holdingsOnly">
  ) => {
    const current = {
      id: randomUUID(),
      question: "继续",
      answer: null,
      ...mode,
    };
    return chatRequestSchema.parse(
      JSON.parse(chatPayload([...timeline, current]).body)
    );
  };
  const question = { role: "user", content: "继续" };
  assert.deepEqual(ask(chatScope("2026-10")), {
    local: true,
    historyMonth: "2026-10",
    review: october.review,
    messages: [question],
  });
  assert.deepEqual(ask({ local: true }), { local: true, messages: [question] });
  assert.deepEqual(ask(chatScope(null)), {
    holdingsOnly: true,
    messages: [
      { role: "user", content: "持仓" },
      { role: "assistant", content: "持仓回答" },
      question,
    ],
  });
});
