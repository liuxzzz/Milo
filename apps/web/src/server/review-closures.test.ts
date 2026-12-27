import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  chatRequestSchema,
  chatResponseSchema,
  conversationTurnSchema,
  type ReviewClosures,
  type ReviewTimeline,
  reviewClosuresSchema,
  reviewScopeSchema,
  reviewTimelineSchema,
} from "@milo/contracts";

const month = "2026-01";
const revision = randomUUID();
const history = {
  start: "2025-12-01",
  end: "2026-02-12",
  versions: [randomUUID(), revision, randomUUID()],
};
const scope = {
  history,
  account: 2,
  index: 5,
  cutoff: "2026-01-29",
  limit: 3,
  choices: ["K1", "K2", "K3"],
};
const review = {
  kind: "ths",
  month,
  revision,
  view: "cleared",
  closures: scope,
} as const;
// January's close belongs to a February summary with three complete cycles.
// A comparison ending at cycle two retains the original C, T and cycle numbers.
const first = {
  ref: "K1",
  source: "C2-5",
  sourceMonth: "2026-02",
  openDate: "2026-01-20",
  closeDate: scope.cutoff,
  cycleNumber: 2,
  days: 9,
  buys: 1,
  sells: 1,
  profit: "-12.34",
  fee: "0.09",
};
const second = {
  ...first,
  ref: "K2",
  openDate: "2025-12-28",
  closeDate: "2026-01-02",
  days: 5,
  cycleNumber: 1,
  profit: "0.00000001",
};
const third = {
  ...first,
  ref: "K3",
  source: "C1-1",
  sourceMonth: "2025-12",
  openDate: "2025-12-08",
  closeDate: "2025-12-17",
  cycleNumber: 1,
  profit: null,
  fee: null,
};
const closures: ReviewClosures = {
  limit: 3,
  currency: "CNY",
  items: [first, second, third],
};
const text = "清仓比较";
const result = { review, closures };
const turn = {
  id: randomUUID(),
  question: "对比最近3次清仓",
  answer: text,
  local: true,
  historyMonth: month,
  ...result,
};

test("closure cards keep the provider month and split the same C record in reverse chronological order", () => {
  assert.deepEqual(reviewClosuresSchema.parse(closures), closures);
  assert.ok(chatResponseSchema.safeParse({ text, ...result }).success);
  assert.deepEqual(conversationTurnSchema.parse(turn), turn);
  // C indices may change between records from one account in a month.
  const june = {
    ...first,
    sourceMonth: "2026-06",
    openDate: "2026-06-11",
    closeDate: "2026-06-20",
    cycleNumber: 1,
  };
  const prior = {
    ...june,
    ref: "K2",
    source: "C2-4",
    openDate: "2026-06-01",
    closeDate: "2026-06-10",
  };
  assert.ok(
    reviewClosuresSchema.safeParse({ ...closures, items: [june, prior] })
      .success
  );
  assert.equal(
    reviewClosuresSchema.safeParse({
      ...closures,
      items: [june, { ...prior, source: "C1-4" }],
    }).success,
    false
  );
  for (const items of [
    [second, first, third],
    [first, { ...second, ref: "K1" }, third],
    [first, { ...second, cycleNumber: 2 }, third],
    [first, { ...second, source: "C2-4" }, third],
    [first, { ...second, sourceMonth: "2026-01" }, third],
    [first, second, { ...third, sourceMonth: "2025-11" }],
    [
      first,
      second,
      { ...third, openDate: "2025-12-19", closeDate: second.openDate },
    ],
    [first, second, { ...third, sourceMonth: undefined }],
    [{ ...first, days: 10 }, second, third],
    [{ ...first, sells: 10 }, second, third],
    [{ ...first, note: "原始备注" }, second, third],
  ]) {
    assert.equal(
      reviewClosuresSchema.safeParse({ ...closures, items }).success,
      false
    );
  }
});

test("money needs a common currency, finite decimal strings and paired nonnegative fees", () => {
  for (const patch of [
    { profit: "NaN" },
    { profit: "Infinity" },
    { profit: "1e4" },
    { profit: "1,000" },
    { profit: "9".repeat(513) },
    { fee: "-0.1" },
    { fee: "" },
    { fee: null },
    { profit: null },
  ]) {
    const items = [{ ...first, ...patch }, second, third];
    assert.equal(
      reviewClosuresSchema.safeParse({ ...closures, items }).success,
      false
    );
  }
  assert.equal(
    reviewClosuresSchema.safeParse({ ...closures, currency: null }).success,
    false
  );
  const unpriced = closures.items.map((row) => ({
    ...row,
    profit: null,
    fee: null,
  }));
  assert.ok(
    reviewClosuresSchema.safeParse({
      ...closures,
      currency: null,
      items: unpriced,
    }).success
  );
});

test("the selected month's revision is pinned at any offset, including across a year boundary", () => {
  const keys = ["2025-12", month, "2026-02"];
  for (const [i, key] of keys.entries()) {
    const value = { ...review, month: key, revision: history.versions[i] };
    assert.ok(reviewScopeSchema.safeParse(value).success);
    assert.equal(
      reviewScopeSchema.safeParse({ ...value, revision: randomUUID() }).success,
      false
    );
  }
  assert.ok(
    reviewScopeSchema.safeParse({
      ...review,
      month: "2026-03",
      revision: randomUUID(),
    }).success
  );
  const forged = {
    ...scope,
    history: { ...history, versions: history.versions.map(() => randomUUID()) },
  };
  for (const change of [
    { closures: forged },
    { closures: { ...scope, history: { ...history, versions: [revision] } } },
    { instrument: "fund" },
    { direction: "gain" },
    { view: "trades" },
    { offset: 0 },
  ]) {
    assert.equal(
      reviewScopeSchema.safeParse({ ...review, ...change }).success,
      false
    );
  }
});

test("a card is exclusive to its local, answered turn and cannot be anonymous or mixed with another figure", () => {
  for (const change of [
    { review: undefined },
    { review: { ...review, closures: undefined } },
    {
      charts: [
        {
          title: "持仓占比",
          currency: "CNY",
          count: 1,
          items: [{ label: "A", amount: "1" }],
        },
      ],
    },
    { draftId: randomUUID() },
    { review: { ...review, closures: { ...scope, index: 4 } } },
    { review: { ...review, closures: { ...scope, account: 1 } } },
    { review: { ...review, closures: { ...scope, cutoff: "2026-01-30" } } },
    { review: { ...review, closures: { ...scope, choices: ["K1", "K2"] } } },
    { review: { ...review, closures: { ...scope, limit: 4 } } },
    {
      review: {
        ...review,
        closures: {
          ...scope,
          history: {
            ...history,
            start: "2026-01-01",
            versions: history.versions.slice(1),
          },
        },
      },
    },
  ]) {
    assert.equal(
      chatResponseSchema.safeParse({ text, ...result, ...change }).success,
      false
    );
    assert.equal(
      conversationTurnSchema.safeParse({ ...turn, ...change }).success,
      false
    );
  }
  const messages = [{ role: "user", content: "K1" }];
  assert.ok(
    chatRequestSchema.safeParse({
      local: true,
      historyMonth: month,
      messages,
      review,
    }).success
  );
  for (const mode of [
    {},
    { local: true },
    { historyMonth: month },
    { holdingsOnly: true },
    { local: true, historyMonth: "2026-02" },
    { local: true, historyMonth: month, allocation: true },
  ]) {
    assert.equal(
      chatRequestSchema.safeParse({ ...mode, messages, review }).success,
      false
    );
  }
  for (const change of [
    { id: undefined },
    { question: "" },
    { answer: null },
    { local: undefined },
    { historyMonth: undefined },
    { historyMonth: "2025-12" },
    { holdingsOnly: true },
    { allocation: true },
    { confirmingDraftId: randomUUID() },
  ]) {
    assert.equal(
      conversationTurnSchema.safeParse({ ...turn, ...change }).success,
      false
    );
  }
});

const replay = {
  month: first.sourceMonth,
  account: 2,
  offset: 0,
  cycleNumber: 2,
};
const selected = { ...scope, selected: "K1", replay };
const detail = { ...review, closures: selected };
const timeline: ReviewTimeline = {
  kind: "cycle",
  count: 6,
  cycleCount: 3,
  offset: 0,
  items: [
    second.openDate,
    second.closeDate,
    first.openDate,
    first.closeDate,
    "2026-02-05",
    history.end,
  ].map((date, i) => ({
    date,
    ref: `T${i + 1}`,
    account: date.startsWith(replay.month) ? 2 : 1,
    book: "stock",
    currency: "CNY",
    label: "测试证券",
    operation: i % 2 ? "卖出" : "买入",
    quantity: "1",
    price: null,
    fee: null,
    amount: null,
    cycleNumber: Math.floor(i / 2) + 1,
    phase: i % 2 ? "清仓" : "建仓",
    before: i % 2 ? "1" : "0",
    after: i % 2 ? "0" : "1",
  })),
};

test("a K replay keeps the complete source across the cutoff but cannot escape its month, dates, account or page", () => {
  const response = { text, review: detail, timeline };
  assert.ok(chatResponseSchema.safeParse(response).success);
  assert.ok(
    conversationTurnSchema.safeParse({
      ...turn,
      closures: undefined,
      review: detail,
      timeline,
    }).success
  );
  const shifted = (index: number, date: string) => ({
    ...timeline,
    items: timeline.items.map((row, i) =>
      i === index ? { ...row, date } : row
    ),
  });
  for (const wrong of [
    shifted(0, "2025-11-30"),
    shifted(5, "2026-02-13"),
    {
      kind: "window",
      offset: 0,
      count: 1,
      items: [
        {
          ref: "L1",
          side: "period",
          date: scope.cutoff,
          account: 1,
          book: "stock",
          currency: "CNY",
          label: "测试证券",
          operation: "卖出",
          quantity: "1",
          price: null,
          fee: null,
          amount: null,
        },
      ],
    },
    {
      ...timeline,
      items: timeline.items.map((row) => ({ ...row, account: 1 })),
    },
    { ...timeline, selected: "T1" },
  ]) {
    assert.ok(reviewTimelineSchema.safeParse(wrong).success);
    assert.equal(
      chatResponseSchema.safeParse({ ...response, timeline: wrong }).success,
      false
    );
  }
  for (const wrong of [
    { ...replay, account: 1 },
    { ...replay, month: "2026-01" },
    { ...replay, month: "2026-03" },
    { ...replay, offset: 6 },
    { ...replay, step: 7 },
    { ...replay, cycleNumber: 4 },
  ]) {
    const invalid = { ...detail, closures: { ...selected, replay: wrong } };
    assert.equal(
      chatResponseSchema.safeParse({ ...response, review: invalid }).success,
      false
    );
  }
  assert.equal(
    chatResponseSchema.safeParse({ ...response, review }).success,
    false
  );
  assert.equal(
    chatResponseSchema.safeParse({ ...response, closures }).success,
    false
  );
  assert.equal(
    chatResponseSchema.safeParse({
      ...response,
      review: { ...review, closures: { ...selected, selected: "K4" } },
    }).success,
    false
  );
});

test("an error may retain local review coordinates without a card or timeline", () => {
  for (const prior of [review, detail]) {
    const error = {
      ...turn,
      closures: undefined,
      review: prior,
      answer: "请核对原编号",
    };
    assert.ok(
      chatResponseSchema.safeParse({ text: error.answer, review: prior })
        .success
    );
    assert.ok(conversationTurnSchema.safeParse(error).success);
    assert.equal(
      conversationTurnSchema.safeParse({ ...error, answer: null }).success,
      false
    );
    assert.equal(
      conversationTurnSchema.safeParse({ ...error, local: undefined }).success,
      false
    );
    assert.equal(
      conversationTurnSchema.safeParse({
        ...error,
        confirmingDraftId: randomUUID(),
      }).success,
      false
    );
  }
});
