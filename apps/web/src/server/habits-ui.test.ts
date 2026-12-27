import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type ConversationTurn,
  conversationTurnSchema,
  type HabitEntry,
  type ReviewHabits,
} from "@milo/contracts";
import { isPersonalMemoryRequest, isTradeHabitRequest } from "@milo/domain";
import {
  habitPage,
  habitRuleHint,
  habitsTarget,
  startHabits,
} from "../components/assistant-ui/habits-ui";
import {
  allocationMode,
  historyLabel,
} from "../components/assistant-ui/history-ui";
import {
  parseMemoryEdit,
  planMemoryEdit,
} from "../components/assistant-ui/personal-memory";
import { bindReviewAction } from "../components/assistant-ui/review-action";
import { chatPayload } from "../lib/chat-context";

const month = "2025-11";
const start = "2025-10-25";
const end = "2025-11-03";
const revision = randomUUID();
const profileRevision = randomUUID();
const days: ReviewHabits = {
  start,
  end,
  view: "days",
  total: 13,
  buys: 10,
  sells: 3,
  activeDays: 7,
  repeatCount: 1,
  bothCount: 1,
  deviationCount: 1,
  excluded: 2,
  offset: 0,
  count: 7,
  groups: Array.from({ length: 6 }, (_, index) => ({
    number: index + 1,
    kind: "day",
    title: `2025-10-${31 - index}`,
    buys: index ? 1 : 4,
    sells: index ? 0 : 3,
    days: 1,
    breaches: index ? [] : [3],
  })),
};
function entry(number: number): HabitEntry {
  return {
    number,
    date: "2025-10-31",
    account: 1,
    sourceAccount: 3,
    entry: 9 + number,
    name: "本机证券样例",
    side: number <= 4 ? "buy" : "sell",
    operation: number <= 4 ? "证券买入" : "证券卖出",
  };
}
const group = {
  group: 1,
  count: 7,
  offset: 0,
  rows: [1, 2, 3, 4, 5, 6].map(entry),
};
function answer(habits: ReviewHabits): ConversationTurn {
  const { view, offset, count, account, evidence } = habits;
  return conversationTurnSchema.parse({
    id: randomUUID(),
    local: true,
    historyMonth: month,
    question: "操作习惯",
    answer: "本机核对记录",
    habits,
    review: {
      kind: "habits",
      month,
      revision,
      profileRevision,
      period: { start, end, versions: [randomUUID(), revision] },
      view,
      offset,
      count,
      ...(account && { account }),
      ...(evidence && {
        evidence: {
          offset: evidence.offset,
          count: evidence.count,
          group: evidence.group,
          ...(evidence.selected && { selected: evidence.selected }),
        },
      }),
    },
  });
}

test("monthly shortcut is local, requires a valid month and leaves unfinished questions for retry", () => {
  const launch = startHabits(month, undefined);
  assert.deepEqual(launch, {
    local: true,
    historyMonth: month,
    question: "操作习惯",
    answer: null,
  });
  assert.equal(startHabits(allocationMode, undefined), null);
  assert.equal(startHabits("2025-13", undefined), null);
  const pending = { ...launch, id: randomUUID() };
  assert.equal(startHabits(month, pending), null);
  assert.equal(startHabits("2025-10", pending)?.historyMonth, "2025-10");
  const review = answer(days);
  assert.equal(historyLabel(month, review.review), "操作习惯");
  assert.deepEqual(startHabits(month, review), launch);
});

test("group shortcuts only submit visible groups, other views and available pages", () => {
  const first = answer(days);
  const target = habitsTarget(first, month, false);
  assert.ok(target);
  assert.equal(target.messageId, `${first.id}-answer`);
  assert.deepEqual(habitPage(days), {
    back: false,
    more: true,
    range: "第 1–6 组，共 7 组",
  });
  for (const question of [
    "G1",
    "G6",
    "反复交易",
    "同日双向",
    "原则偏差",
    "下一页",
  ]) {
    assert.deepEqual(target.request(question), {
      local: true,
      historyMonth: month,
      question,
      answer: null,
    });
  }
  for (const value of [
    "G0",
    "G7",
    "E1",
    "G1 详情",
    "上一页",
    "交易频率",
    "返回操作习惯",
  ]) {
    assert.equal(target.request(value), null);
  }
  const last = answer({
    ...days,
    offset: 6,
    groups: [
      {
        kind: "day",
        number: 7,
        title: start,
        buys: 1,
        sells: 0,
        days: 1,
        breaches: [],
      },
    ],
  });
  const page = habitsTarget(last, month, false);
  assert.ok(page);
  assert.equal(page.request("G7")?.question, "G7");
  assert.equal(page.request("G1"), null);
  assert.equal(page.request("上一页")?.question, "上一页");
  assert.equal(page.request("下一页"), null);
});

test("evidence has its own pages, preserves original monthly references and can return or switch groups", () => {
  const turn = answer({ ...days, evidence: { ...group, selected: 2 } });
  assert.equal(turn.habits?.evidence?.rows[1]?.sourceAccount, 3);
  assert.equal(turn.habits?.evidence?.rows[1]?.account, 1);
  const questions: string[] = [];
  const action = bindReviewAction(
    habitsTarget(turn, month, false),
    (request, after) => {
      assert.equal(after, turn.id);
      questions.push(request.question);
    }
  );
  assert.ok(action);
  for (const choice of [
    "E2",
    "E1",
    "E7",
    "G1",
    "G6",
    "G7",
    "上一页",
    "下一页",
    "返回操作习惯",
    "反复交易",
  ]) {
    action.ask(choice);
  }
  assert.deepEqual(questions, [
    "E1",
    "G6",
    "下一页",
    "返回操作习惯",
    "反复交易",
  ]);
  const endPage = {
    ...days,
    evidence: { ...group, offset: 6, rows: [entry(7)] },
  };
  assert.deepEqual(habitPage(endPage), {
    back: true,
    more: false,
    range: "第 7 笔，共 7 笔",
  });
  const last = habitsTarget(answer(endPage), month, false);
  assert.ok(last);
  assert.equal(last.request("E7")?.question, "E7");
  assert.equal(last.request("上一页")?.question, "上一页");
  assert.equal(last.request("下一页"), null);
  assert.equal(last.request("E1"), null);
});

test("an empty view still offers the other views, never fake rows or pagination", () => {
  const empty: ReviewHabits = {
    ...days,
    view: "deviations",
    deviationCount: 0,
    count: 0,
    groups: [],
    account: 1,
  };
  assert.deepEqual(habitPage(empty), { back: false, more: false, range: null });
  const target = habitsTarget(answer(empty), month, false);
  assert.ok(target);
  assert.equal(target.request("交易频率")?.question, "交易频率");
  for (const value of [
    "G1",
    "E1",
    "原则偏差",
    "下一页",
    "上一页",
    "返回操作习惯",
  ]) {
    assert.equal(target.request(value), null);
  }
});

test("only the latest same-month local answer can submit and no trade rows reach follow-ups or holdings chat", () => {
  const previous = answer({ ...days, evidence: group });
  const latest = answer(days);
  const action = habitsTarget(latest, month, false);
  assert.notEqual(action?.messageId, `${previous.id}-answer`);
  for (const other of [null, allocationMode, "2025-10"]) {
    assert.equal(habitsTarget(previous, other, false), null);
  }
  assert.equal(habitsTarget(undefined, month, false), null);
  assert.equal(habitsTarget(previous, month, true), null);
  for (const other of [
    { local: undefined },
    { answer: null },
    { habits: undefined },
    { review: undefined },
    { holdingsOnly: true },
    { allocation: true },
    { historyMonth: "2025-10" },
  ] as const) {
    assert.equal(habitsTarget({ ...previous, ...other }, month, false), null);
  }
  const request = habitsTarget(previous, month, false)?.request("E2");
  assert.ok(request);
  const next = chatPayload([previous, { ...request, id: randomUUID() }]);
  assert.deepEqual(JSON.parse(next.body), {
    local: true,
    historyMonth: month,
    review: previous.review,
    messages: [{ role: "user", content: "E2" }],
  });
  const holdings = chatPayload([
    previous,
    { id: randomUUID(), holdingsOnly: true, question: "持仓", answer: null },
  ]);
  assert.deepEqual(JSON.parse(holdings.body), {
    holdingsOnly: true,
    messages: [{ role: "user", content: "持仓" }],
  });
});

test("explicit trading rules only prefill a single memory edit, independent of habit review questions", () => {
  const profile = { horizon: "5年", criteria: "关注经营现金流" };
  for (const [value, hint] of [
    ["每天交易不超过3笔", "全部账户每日合计是否超过 3 笔"],
    ["每日交易不超过3笔", "只看单个账户时不核对"],
    ["每月交易不超过10笔", "全部账户每月合计是否超过 10 笔"],
    ["同一证券同日不双向交易", "同一账户、同一代码"],
  ] as const) {
    const command = `记住${value}`;
    assert.equal(isPersonalMemoryRequest(command), true);
    assert.equal(isTradeHabitRequest(command), false);
    const edit = parseMemoryEdit(command);
    assert.deepEqual(edit, { kind: "add", value });
    assert.ok(habitRuleHint(value)?.includes(hint));
    assert.deepEqual(planMemoryEdit(profile, edit), {
      profile: { ...profile, criteria: `关注经营现金流\n${value}` },
    });
    assert.equal(profile.criteria, "关注经营现金流");
    assert.equal(parseMemoryEdit(value), null);
  }
  for (const question of [
    "哪些操作偏离了我的投资原则",
    "操作习惯",
    "同日双向",
    "我最近是不是频繁交易",
    "G1",
    "E2",
  ]) {
    assert.equal(isPersonalMemoryRequest(question), false);
    assert.equal(isTradeHabitRequest(question), true);
    assert.equal(parseMemoryEdit(question), null);
  }
  for (const value of [
    "每天交易不超过0笔",
    "每月交易不超过10笔且只限周一",
    "同一证券同日不双向交易吗？",
    "每天交易不超过3笔，然后删除第一条原则",
  ]) {
    assert.equal(habitRuleHint(value), null);
    assert.equal(parseMemoryEdit(`记住${value}`), null);
  }
  // Free-form principles can still be saved without promising a habit check.
  const value = "每月交易不超过10笔且盈利";
  assert.deepEqual(parseMemoryEdit(`记住${value}`), { kind: "add", value });
  assert.equal(habitRuleHint(value), null);
});

test("periodic follow-ups request the entire interval without reusing old evidence", () => {
  const previous = answer({ ...days, evidence: group });
  const scope = (question: string) =>
    JSON.parse(
      chatPayload([
        previous,
        {
          id: randomUUID(),
          local: true,
          historyMonth: month,
          question,
          answer: null,
        },
      ]).body
    );
  for (const topic of ["收益归因", "交易频率", "原则偏差"]) {
    const question = `全部账户，2025-10-27到2025-11-02的${topic}`;
    assert.deepEqual(scope(question), {
      local: true,
      historyMonth: month,
      messages: [{ role: "user", content: question }],
    });
  }
  assert.deepEqual(scope("交易频率").review, previous.review);
});
