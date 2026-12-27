import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type ConversationTurn,
  conversationTurnSchema,
  type ReviewTimeline,
  reviewTimelineSchema,
} from "@milo/contracts";
import { allocationMode } from "../components/assistant-ui/history-ui";
import { bindReviewAction } from "../components/assistant-ui/review-action";
import {
  type TimelineItem,
  timelineDetails,
  timelinePage,
  timelineTarget,
} from "../components/assistant-ui/timeline-ui";
import { chatPayload } from "../lib/chat-context";

const month = "2026-12";
const revision = randomUUID();
const base = { kind: "ths", month, revision } as const;
const item: TimelineItem = {
  ref: "#2-9",
  account: 2,
  book: "stock",
  currency: "CNY",
  date: "2026-12-04",
  label: "合成证券 ABC",
  operation: "买入",
  quantity: "20",
  price: "0.4000",
  amount: "-8.00",
  fee: "0.0100",
};

const monthly: ReviewTimeline = {
  kind: "month",
  offset: 0,
  count: 7,
  items: [9, 3, 4, 20, 11, 8].map((entry, index) => ({
    ...item,
    date: index < 3 ? item.date : "2026-12-03",
    ref: `#2-${entry}`,
  })),
};
const choices = monthly.items.map((row) => row.ref);
const cycle: ReviewTimeline = {
  kind: "cycle",
  offset: 0,
  count: 2,
  items: [
    {
      ...item,
      ref: "T1",
      phase: "建仓",
      before: "0",
      after: "20",
      basis: "8.0100",
    },
    {
      ...item,
      ref: "T2",
      date: "2026-12-08",
      operation: "卖出",
      amount: "8.02",
      price: "0.401",
      phase: "清仓",
      before: "20",
      after: "0",
      basis: "8.0100",
      realized: "0.00",
    },
  ],
};

function answer(timeline: ReviewTimeline, review: ConversationTurn["review"]) {
  return conversationTurnSchema.parse({
    id: randomUUID(),
    question: "交易时间线",
    answer: "本机流水",
    local: true,
    historyMonth: month,
    timeline,
    review,
  });
}

const list = answer(monthly, { ...base, view: "trades", choices, offset: 0 });

test("monthly timeline preserves original non-sequential ledger ids and display order on the same date", () => {
  const target = timelineTarget(list, month, false);
  assert.ok(target);
  assert.equal(target.messageId, `${list.id}-answer`);
  assert.deepEqual(
    list.timeline?.items.map(({ ref }) => ref),
    choices
  );
  assert.deepEqual(timelinePage(monthly), {
    direction: "从新到旧",
    back: false,
    more: true,
    range: "第 1–6 笔，共 7 笔",
  });
  for (const question of [...choices, "下一页"]) {
    assert.deepEqual(target.request(question), {
      question,
      historyMonth: month,
      local: true,
      answer: null,
    });
  }
  for (const q of ["#2-1", "L1", "T1", "上一页", "返回时间线", "#2-9 备注"]) {
    assert.equal(target.request(q), null);
  }
});

test("detail disables page controls and the selected ref, but keeps other visible rows and return available", () => {
  const detail = answer(
    { ...monthly, selected: "#2-3" },
    {
      ...base,
      view: "trades",
      account: 2,
      entry: 3,
      choices: ["#2-3"],
      timelineOrigin: { offset: 0, choices },
    }
  );
  const calls: string[] = [];
  const action = bindReviewAction(
    timelineTarget(detail, month, false),
    (turn, after) => {
      assert.equal(after, detail.id);
      calls.push(turn.question);
      assert.equal(turn.historyMonth, month);
      assert.equal(turn.local, true);
    }
  );
  assert.ok(action);
  for (const value of ["#2-3", "上一页", "下一页", "#2-4", "返回时间线"]) {
    action.ask(value);
  }
  assert.deepEqual(calls, ["#2-4", "返回时间线"]);
});

test("window pages use global L numbers and the appropriate original account and side", () => {
  const page: ReviewTimeline = {
    kind: "window",
    count: 7,
    offset: 6,
    items: [
      {
        ...item,
        ref: "L7",
        book: "fund",
        side: "earlier",
        currency: null,
        fee: null,
      },
    ],
  };
  const period = {
    start: "2026-12-01",
    end: "2026-12-05",
    versions: [revision],
  };
  const later = { ...period, start: "2026-12-06", end: "2026-12-07" };
  const turn = answer(page, {
    ...base,
    view: "comparison",
    comparison: { earlier: period, later, choices: [], filter: "all" },
    windowRows: { kind: "trades", offset: 6, choices: [7] },
  });
  const target = timelineTarget(turn, month, false);
  assert.ok(target);
  assert.equal(target.request("L7")?.question, "L7");
  assert.equal(target.request("L1"), null);
  assert.equal(target.request("上一页")?.question, "上一页");
  assert.equal(target.request("下一页"), null);
  const [row] = page.items;
  assert.ok(row);
  assert.equal(timelineDetails(row).side, "前期");
  assert.equal(timelineDetails(row).dateKind, "确认日");
  assert.equal(timelineDetails(row).balance, undefined);
});

test("cycle order, quantity progression and verified cost keep source precision, including zero realized profit", () => {
  const turn = answer(cycle, {
    ...base,
    view: "cleared",
    account: 2,
    cycle: { index: 1, versions: [revision] },
  });
  const target = timelineTarget(turn, month, false);
  assert.ok(target);
  assert.equal(target.request("T2")?.question, "T2");
  assert.equal(target.request("L2"), null);
  assert.equal(timelinePage(cycle).direction, "从早到晚");
  const [buy, sale] = cycle.items;
  assert.ok(buy && sale);
  assert.equal(timelineDetails(buy).cost, "含费买入成本 8.0100");
  assert.equal(timelineDetails(buy).realized, undefined);
  assert.equal(timelineDetails(sale).balance, "20 → 0");
  assert.equal(timelineDetails(sale).cost, "分摊成本 8.0100");
  assert.equal(timelineDetails(sale).realized, "已实现盈亏 0.00");
  const incomplete = {
    ...item,
    ref: "T1",
    quantity: null,
    price: null,
    amount: null,
    fee: null,
  };
  const details = timelineDetails(incomplete);
  assert.equal(details.phase, undefined);
  assert.equal(details.balance, undefined);
  assert.equal(details.cost, undefined);
  assert.equal(details.realized, undefined);
  for (const invalid of [
    { ...cycle, items: [sale, buy] },
    { ...cycle, items: [buy, { ...sale, before: "9" }] },
    { ...cycle, items: [incomplete, sale] },
    { ...monthly, selected: "#2-2" },
    { ...monthly, items: monthly.items.slice().reverse() },
  ]) {
    assert.equal(reviewTimelineSchema.safeParse(invalid).success, false);
  }
});

test("older answers and other modes cannot submit. Follow-up bodies never carry timeline items", () => {
  for (const other of [null, allocationMode, "2026-11"]) {
    assert.equal(timelineTarget(list, other, false), null);
  }
  assert.equal(timelineTarget(list, month, true), null);
  assert.equal(timelineTarget(undefined, month, false), null);
  assert.equal(timelineTarget({ ...list, answer: null }, month, false), null);
  assert.equal(
    timelineTarget({ ...list, timeline: undefined }, month, false),
    null
  );
  const next = timelineTarget(list, month, false)?.request("#2-9");
  assert.ok(next);
  const request = chatPayload([list, { ...next, id: randomUUID() }]);
  assert.deepEqual(JSON.parse(request.body), {
    local: true,
    historyMonth: month,
    review: list.review,
    messages: [{ role: "user", content: "#2-9" }],
  });
  const holdings = chatPayload([
    list,
    { id: randomUUID(), holdingsOnly: true, question: "持仓", answer: null },
  ]);
  assert.deepEqual(JSON.parse(holdings.body), {
    holdingsOnly: true,
    messages: [{ role: "user", content: "持仓" }],
  });
});
