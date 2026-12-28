import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type AllocationChart,
  allocationChartSchema,
  conversationMessageSchema,
  conversationTurnSchema,
} from "@milo/contracts";
import {
  allocationAction,
  allocationCurrency,
  allocationOptions,
  allocationWidth,
  latestAllocation,
  scenarioLimit,
  scenarioQuestion,
} from "../components/assistant-ui/allocation-ui";
import {
  allocationMode,
  chatScope,
  draftKey,
  historyLabel,
  sameScope,
  turnMode,
  visibleTurn,
} from "../components/assistant-ui/history-ui";
import { chatPayload } from "../lib/chat-context";

const mode = allocationMode;
const first: AllocationChart = {
  importedAt: "2026-12-02T08:00:00Z",
  accountCount: 3,
  currency: "CNY",
  currencies: ["CNY", "USD", "unknown"],
  offset: 0,
  count: 7,
  total: "100.00000000000000000000",
  topThreePercent: "65.00",
  largestPercent: "30.00",
  items: [30, 20, 15, 12, 10, 8].map((market, i) => ({
    rank: i + 1,
    symbol: `ABC${i}`,
    name: `本机样例${i}`,
    fund: false,
    marketValue: String(market),
    quantity: null,
    weightPercent: market.toFixed(2),
  })),
};
const last: AllocationChart = {
  ...first,
  offset: 6,
  selected: 7,
  items: [
    {
      rank: 7,
      name: null,
      symbol: "B",
      fund: true,
      marketValue: "5",
      quantity: "0.5000",
      weightPercent: "5.00",
    },
  ],
};

function answer(chart: AllocationChart) {
  const { importedAt, offset, account, currency, selected } = chart;
  return conversationTurnSchema.parse({
    id: randomUUID(),
    ...chatScope(mode),
    allocationChart: chart,
    question: latestAllocation,
    answer: "本机分布",
    review: {
      kind: "allocation",
      importedAt,
      account,
      currency,
      offset,
      selected,
    },
  });
}

test("allocation has its own local scope, composer draft and retry state without a history month", () => {
  const scopes = [mode, "2026-12", null];
  const id = randomUUID();
  assert.equal(new Set(scopes.map((m) => draftKey(id, m))).size, 3);
  const scope = chatScope(mode);
  assert.deepEqual(scope, { local: true, allocation: true });
  const pending = { id, ...scope, question: latestAllocation, answer: null };
  assert.ok(visibleTurn(pending));
  assert.equal(historyLabel(mode, undefined), "持仓分布");
  assert.equal(turnMode(pending), mode);
  for (const value of scopes) {
    assert.equal(sameScope(pending, value), value === mode);
    assert.equal(
      sameScope(
        { id, ...chatScope(value), question: "提问", answer: null },
        mode
      ),
      value === mode
    );
  }
  assert.equal(visibleTurn({ ...pending, historyMonth: "2026-12" }), false);
  assert.equal(visibleTurn({ ...pending, holdingsOnly: true }), false);
  const request = conversationMessageSchema.parse({
    id,
    ...scope,
    after: null,
    question: latestAllocation,
  });
  assert.equal(request.allocation, true);
  assert.equal(request.historyMonth, undefined);
});

test("latest allocation answer permits only supported commands from its own page and account directory", () => {
  const previous = answer(first);
  const calls: string[] = [];
  const action = allocationAction(previous, mode, false, (question, after) => {
    assert.equal(after, previous.id);
    calls.push(question);
  });
  assert.ok(action);
  assert.equal(action.messageId, `${previous.id}-answer`);
  const allowed = [
    "账户1",
    "账户3",
    "全部账户",
    "只看 CNY",
    "只看 USD",
    "只看币种未知",
    "H1",
    "H6",
    "下一页",
    latestAllocation,
  ];
  for (const q of [
    ...allowed,
    "H7",
    "上一页",
    "返回分布",
    "账户4",
    "账户01",
    "只看 EUR",
    "H1 备注",
  ]) {
    action.ask(q);
  }
  assert.deepEqual(calls, allowed);
  const next = allocationAction(answer(last), mode, false, (q) =>
    calls.push(q)
  );
  assert.ok(next);
  for (const q of ["H1", "H7", "下一页", "上一页", "返回分布"]) {
    next.ask(q);
  }
  assert.deepEqual(calls, [...allowed, "H7", "上一页", "返回分布"]);
});

test("holdings, monthly, busy, incomplete and non-chart messages have no allocation action", () => {
  const turn = answer(first);
  const fail = () => assert.fail("unexpected submit");
  assert.equal(allocationAction(turn, null, false, fail), undefined);
  assert.equal(allocationAction(turn, "2026-12", false, fail), undefined);
  assert.equal(allocationAction(turn, mode, true, fail), undefined);
  assert.equal(allocationAction(undefined, mode, false, fail), undefined);
  for (const row of [
    { ...turn, answer: null },
    { ...turn, allocationChart: undefined },
    { ...turn, local: undefined },
    { ...turn, allocation: undefined },
    { ...turn, review: undefined },
  ]) {
    assert.equal(allocationAction(row, mode, false, fail), undefined);
  }
});

test("bars use the full currency group as denominator and missing weights never draw as zero", () => {
  const [row] = first.items;
  assert.ok(row);
  assert.equal(allocationWidth(first, row), "30%");
  assert.equal(allocationWidth(first, { ...row, weightPercent: "0.00" }), "0%");
  assert.equal(allocationWidth(first, { ...row, marketValue: null }), null);
  assert.equal(allocationWidth(first, { ...row, weightPercent: null }), null);
  const unknown = allocationChartSchema.parse({
    ...first,
    currency: "unknown",
    total: null,
    topThreePercent: null,
    largestPercent: null,
    count: 1,
    items: [{ ...row, account: 2, weightPercent: null }],
  });
  const byAccount = [{ account: 2, count: 1 }];
  assert.ok(allocationChartSchema.safeParse({ ...unknown, byAccount }).success);
  assert.ok(!allocationChartSchema.safeParse({ ...first, byAccount }).success);
  for (const invalid of [
    [{ account: 1, count: 1 }],
    [{ account: 2, count: 2 }],
    [
      { account: 2, count: 1 },
      { account: 2, count: 1 },
    ],
  ]) {
    assert.ok(
      !allocationChartSchema.safeParse({ ...unknown, byAccount: invalid })
        .success
    );
  }
  assert.equal(allocationWidth(unknown, row), null);
  assert.equal(allocationCurrency(unknown.currency), "币种未知");
  assert.equal(allocationOptions(unknown).currency?.question, "只看币种未知");
  assert.equal(allocationOptions(last).back, true);
  assert.equal(allocationOptions(last).more, false);
  assert.equal(allocationOptions(first).more, true);
  assert.equal(allocationOptions(first).back, false);
  assert.equal(
    allocationChartSchema.safeParse({ ...unknown, items: [row] }).success,
    false
  );
});

test("subsequent local requests carry the allocation scope only, with no amounts, names or holdings history", () => {
  const previous = answer(first);
  const request = (key: string | null) => {
    const current = {
      id: randomUUID(),
      ...chatScope(key),
      question: "下一页",
      answer: null,
    };
    return JSON.parse(chatPayload([previous, current]).body);
  };
  const messages = [{ role: "user", content: "下一页" }];
  assert.deepEqual(request(mode), {
    local: true,
    allocation: true,
    review: JSON.parse(JSON.stringify(previous.review)),
    messages,
  });
  assert.deepEqual(request("2026-12"), {
    local: true,
    historyMonth: "2026-12",
    messages,
  });
  assert.deepEqual(request(null), { holdingsOnly: true, messages });
});

test("a scenario can only submit a canonical percentage for the selected holding on the active page", () => {
  const turn = answer(last);
  const calls: string[] = [];
  const action = allocationAction(turn, mode, false, (question, after) => {
    assert.equal(after, turn.id);
    calls.push(question);
  });
  assert.ok(action);
  assert.equal(scenarioLimit(last), null);
  const valid = ["0", "0.0001", "10", "10.50", "99.9999", "100", "100.0000"];
  for (const value of valid) {
    const question = scenarioQuestion(last, value);
    assert.equal(question, `试算 H7 调至 ${value}%`);
    action.ask(question);
  }
  for (const value of [
    "",
    " ",
    "-1",
    "+1",
    "01",
    "100.0001",
    "101",
    "0.00001",
    ".5",
    "5.",
    "1e1",
    "10%",
    "10%\n账户2",
    "１０",
    "NaN",
    "10 ",
    "10\n",
  ]) {
    assert.equal(scenarioQuestion(last, value), null, value);
    action.ask(`试算 H7 调至 ${value}%`);
  }
  for (const question of [
    "试算 H1 调至 10%",
    "试算 H07 调至 10%",
    "试算 H7 调至 10%\n交易",
    "试算 H7 调至 10% 账户1",
    "账户2 试算 H7 调至 10%",
    "试算 H7 调至 10% USD",
  ]) {
    action.ask(question);
  }
  assert.deepEqual(
    calls,
    valid.map((value) => `试算 H7 调至 ${value}%`)
  );
});

test("scenario controls stay unavailable without a safe selected instrument, currency and denominator", () => {
  const [row] = last.items;
  assert.ok(row);
  const missing = {
    ...last,
    total: null,
    topThreePercent: null,
    largestPercent: null,
    items: [{ ...row, marketValue: null, weightPercent: null }],
  };
  for (const chart of [
    first,
    missing,
    {
      ...missing,
      total: "0.00",
      items: [{ ...row, marketValue: "0", weightPercent: null }],
    },
    {
      ...missing,
      currency: "unknown",
      items: [{ ...row, account: 1, weightPercent: null }],
    },
    { ...last, currency: "XYZ", currencies: ["XYZ"] },
    { ...last, items: [{ ...row, symbol: "已隐藏" }] },
  ]) {
    assert.ok(scenarioLimit(chart));
    assert.equal(scenarioQuestion(chart, "10"), null);
    const action = allocationAction(answer(chart), mode, false, () =>
      assert.fail("blocked scenario")
    );
    assert.ok(action);
    action.ask(`试算 H${chart.selected ?? 1} 调至 10%`);
  }
  const turn = answer({ ...first, selected: 1 });
  const fail = () => assert.fail("stale scenario");
  for (const patch of [
    { selected: 2 },
    { account: 1 },
    { currency: "USD" },
    { importedAt: "2026-12-03T08:00:00Z" },
  ]) {
    const allocationChart = { ...first, selected: 1, ...patch };
    assert.equal(
      allocationAction({ ...turn, allocationChart }, mode, false, fail),
      undefined
    );
  }
  assert.equal(allocationAction(turn, mode, true, fail), undefined);
  assert.equal(allocationAction(turn, null, false, fail), undefined);
});

test("another trial keeps the original portfolio and local scope without carrying the previous hypothetical values", () => {
  const chart = {
    ...first,
    selected: 1,
    account: 2,
    scenario: {
      targetPercent: "10",
      targetValue: "10",
      delta: "-20",
      cash: "20",
      topThreeAfter: "47.00",
    },
  };
  const previous = answer(chart);
  const send: string[] = [];
  const action = allocationAction(previous, mode, false, (question) =>
    send.push(question)
  );
  assert.ok(action);
  action.ask("试算 H2 调至 50%");
  action.ask("试算 H1 调至 50%");
  assert.deepEqual(send, ["试算 H1 调至 50%"]);
  const current = {
    ...chatScope(mode),
    id: randomUUID(),
    question: send[0] ?? "",
    answer: null,
  };
  assert.deepEqual(JSON.parse(chatPayload([previous, current]).body), {
    local: true,
    allocation: true,
    review: {
      kind: "allocation",
      importedAt: first.importedAt,
      currency: "CNY",
      offset: 0,
      account: 2,
      selected: 1,
    },
    messages: [{ role: "user", content: "试算 H1 调至 50%" }],
  });
  assert.deepEqual(previous.allocationChart, chart);
});

test("typed simulations never borrow an old H number after an unrelated or unfinished turn", () => {
  const previous = answer(last);
  const pending = {
    ...chatScope(mode),
    id: randomUUID(),
    question: "再调至10%",
    answer: null,
  };
  const ready = JSON.parse(chatPayload([previous, pending]).body);
  assert.equal(ready.review.selected, 7);
  for (const other of [null, "2026-11", mode]) {
    const interleaved = {
      id: randomUUID(),
      ...chatScope(other),
      question: "普通问题",
      answer: other === mode ? null : "普通回答",
    };
    const value = JSON.parse(
      chatPayload([previous, interleaved, pending]).body
    );
    assert.deepEqual(value, {
      local: true,
      allocation: true,
      messages: [{ role: "user", content: pending.question }],
    });
  }
});
