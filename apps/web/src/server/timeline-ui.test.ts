import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type ConversationTurn,
  conversationTurnSchema,
  formatRedemptionQuestion,
  type RedemptionTerms,
  type ReviewClosures,
  type ReviewTimeline,
  reviewTimelineSchema,
} from "@milo/contracts";
import {
  allocationMode,
  historyLabel,
} from "../components/assistant-ui/history-ui";
import { bindReviewAction } from "../components/assistant-ui/review-action";
import {
  closureAmounts,
  redemptionRequest,
  supportsRedemption,
  type TimelineItem,
  timelineAction,
  timelineDetails,
  timelineJumps,
  timelinePage,
  timelineRedemption,
  timelineSaleQuestion,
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

function grouped(offset: number): ReviewTimeline {
  // The third and sixth cycles each straddle a six-row page boundary.
  const entries: TimelineItem[] = [];
  function trade(
    cycleNumber: number,
    phase: TimelineItem["phase"],
    before: string,
    after: string,
    quantity: string
  ) {
    const n = entries.length + 1;
    entries.push({
      ...item,
      operation: "已隐藏",
      date: `2026-12-${String(n).padStart(2, "0")}`,
      ref: `T${n}`,
      price: null,
      amount: null,
      fee: null,
      cycleNumber,
      phase,
      before,
      after,
      quantity,
    });
  }
  const full = "1.00000000000000000001";
  trade(1, "建仓", "0", "1", "1");
  trade(1, "加仓", "1", full, "+1e-20");
  trade(1, "清仓", full, "0", full);
  for (let n = 2; n <= 7; n += 1) {
    trade(n, "建仓", "0", "20", "20");
    trade(n, "清仓", "20", "0", "20");
  }
  return {
    kind: "cycle",
    count: entries.length,
    cycleCount: 7,
    offset,
    items: entries.slice(offset, offset + 6),
  };
}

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

function monthlySale(operation: string, book: TimelineItem["book"] = "stock") {
  const selected = "#1-2";
  const rows = [selected, "#1-1"].map((ref) => ({
    ...item,
    ref,
    account: 1,
    book,
    operation,
  }));
  return answer(
    { kind: "month", offset: 0, count: 2, items: rows, selected },
    {
      ...base,
      view: "trades",
      account: 1,
      entry: 2,
      choices: [selected],
      timelineOrigin: { offset: 0, choices: rows.map((row) => row.ref) },
    }
  );
}

const terms = {
  startMonth: "2026-10",
  nav: "1.0234",
  navDate: "2026-12-03",
  validFrom: "2026-12-03",
  validThrough: "2026-12-08",
  tiers: [
    { days: 0, rate: "0.4" },
    { days: 30, rate: "0" },
  ],
} satisfies RedemptionTerms;

function redemptionForm() {
  const form = new FormData();
  const { tiers, ...fields } = terms;
  for (const [name, value] of Object.entries(fields)) {
    form.set(name, value);
  }
  for (const { days, rate } of tiers) {
    form.append("days", String(days));
    form.append("rate", rate);
  }
  form.set("confirmed", "yes");
  return form;
}

test("only an explicitly confirmed redemption with complete evidence produces a local question", () => {
  const row: TimelineItem = { ...item, book: "fund", operation: "基金赎回" };
  const form = redemptionForm();
  assert.deepEqual(redemptionRequest(row, form), {
    question: formatRedemptionQuestion(row.ref, terms),
  });
  form.set("net", "20.47");
  form.set("fee", "0");
  assert.deepEqual(redemptionRequest({ ...row, currency: null }, form), {
    question: formatRedemptionQuestion(row.ref, {
      ...terms,
      net: "20.47",
      fee: "0",
    }),
  });
  assert.ok(redemptionRequest({ ...row, currency: "USD" }, form).error);
  assert.ok(redemptionRequest(item, form).error);
  for (const [name, value] of [
    ["confirmed", ""],
    ["startMonth", "2027-01"],
    ["navDate", "2026-12-05"],
    ["validFrom", "2026-12-04"],
    ["validThrough", "2026-12-03"],
    ["nav", "0"],
    ["nav", "1.000000001"],
    ["fee", "1.001"],
    ["net", "-1"],
    ["rate", ""],
  ] as const) {
    const invalid = redemptionForm();
    invalid.set(name, value);
    assert.ok(redemptionRequest(row, invalid).error, name);
  }
  for (const [start, rate] of [
    ["", "1"],
    ["1e2", "1"],
    ["30", "1"],
    ["29", "1"],
    ["365001", "1"],
    ["31", "100.1"],
    ["31", ""],
    ["31", "1.5%"],
  ] as const) {
    const invalid = redemptionForm();
    invalid.append("days", start);
    invalid.append("rate", rate);
    assert.ok(redemptionRequest(row, invalid).error);
  }
  const full = redemptionForm();
  for (let i = 31; i <= 40; i += 1) {
    full.append("days", String(i));
    full.append("rate", "0");
  }
  assert.ok(redemptionRequest(row, full).question);
  full.append("days", "41");
  full.append("rate", "0");
  assert.ok(redemptionRequest(row, full).error);
});

test("a blocked redemption keeps the source and return action without offering a fee form", () => {
  const turn = monthlySale("赎回", "fund");
  assert.ok(turn.timeline && turn.review?.kind === "ths");
  const timeline = { ...turn.timeline, redemptionBlocked: true as const };
  const blocked = { ...turn, timeline };
  assert.ok(conversationTurnSchema.safeParse(blocked).success);
  assert.equal(timelineRedemption(timeline), undefined);
  const target = timelineTarget(blocked, month, false);
  assert.ok(target);
  assert.ok(target.request("返回时间线"));
  assert.equal(target.request(formatRedemptionQuestion("#1-2", terms)), null);
  assert.equal(
    reviewTimelineSchema.safeParse({ ...timeline, selected: undefined })
      .success,
    false
  );
  assert.equal(
    reviewTimelineSchema.safeParse({
      ...monthlySale("卖出").timeline,
      redemptionBlocked: true,
    }).success,
    false
  );
  const redemption = { ref: "#1-2", account: 1, entry: 2, date: item.date };
  const review = { ...turn.review, redemption };
  assert.ok(conversationTurnSchema.safeParse({ ...turn, review }).success);
  assert.equal(
    conversationTurnSchema.safeParse({ ...blocked, review }).success,
    false
  );
});

test("fund fee actions keep the original monthly selection, never another row or raw text", () => {
  const turn = monthlySale("赎回", "fund");
  assert.ok(turn.timeline);
  const row = timelineRedemption(turn.timeline);
  assert.ok(row);
  assert.equal(row.ref, "#1-2");
  assert.ok(supportsRedemption(row));
  assert.equal(timelineSaleQuestion(turn.timeline), undefined);
  assert.equal(
    timelineRedemption({ ...turn.timeline, selected: undefined }),
    undefined
  );
  assert.equal(timelineRedemption({ ...cycle, selected: "T2" }), undefined);
  const question = formatRedemptionQuestion(row.ref, terms);
  const calls: string[] = [];
  const action = bindReviewAction(
    timelineTarget(turn, month, false),
    (request, after) => {
      assert.equal(after, turn.id);
      calls.push(request.question);
      assert.deepEqual(
        JSON.parse(chatPayload([turn, { ...request, id: randomUUID() }]).body),
        {
          local: true,
          historyMonth: month,
          review: turn.review,
          messages: [{ role: "user", content: question }],
        }
      );
    }
  );
  assert.ok(action);
  for (const candidate of [
    formatRedemptionQuestion("#1-1", terms),
    formatRedemptionQuestion("L1", terms),
    formatRedemptionQuestion(row.ref, { ...terms, navDate: "2026-12-05" }),
    formatRedemptionQuestion(row.ref, { ...terms, validThrough: "2026-12-03" }),
    "试算赎回费",
    "#1-2 试算赎回费",
    "#1-2 这笔卖出赚了多少",
    `${question} 任意文字`,
    question,
  ]) {
    action.ask(candidate);
  }
  assert.deepEqual(calls, [question]);
  assert.equal(timelineTarget(turn, month, true), null);
  assert.equal(timelineTarget(turn, "2026-11", false), null);
  assert.equal(timelineTarget({ ...turn, answer: null }, month, false), null);
  const mismatched = {
    ...turn,
    timeline: { ...turn.timeline, selected: "#1-1" },
  };
  const wrong = formatRedemptionQuestion("#1-1", terms);
  assert.equal(timelineTarget(mismatched, month, false)?.request(wrong), null);
  const foreign = {
    ...turn,
    timeline: {
      ...turn.timeline,
      items: turn.timeline.items.map((r) => ({ ...r, currency: "USD" })),
    },
  };
  for (const other of [
    monthlySale("赎回"),
    monthlySale("申购", "fund"),
    monthlySale("撤销赎回", "fund"),
    monthlySale("卖出", "fund"),
    foreign,
    list,
  ]) {
    const target = timelineTarget(other, month, false);
    assert.ok(target);
    assert.equal(target.request(question), null);
  }
});

test("only the selected monthly sale can request its profit, bound to the original turn and local month", () => {
  const turn = monthlySale("证券卖出成交");
  const question = "#1-2 这笔卖出赚了多少";
  assert.ok(turn.timeline);
  assert.equal(timelineSaleQuestion(turn.timeline), question);
  const calls: string[] = [];
  const action = bindReviewAction(
    timelineTarget(turn, month, false),
    (request, after) => {
      assert.equal(after, turn.id);
      calls.push(request.question);
      assert.deepEqual(
        JSON.parse(chatPayload([turn, { ...request, id: randomUUID() }]).body),
        {
          local: true,
          historyMonth: month,
          review: turn.review,
          messages: [{ role: "user", content: question }],
        }
      );
    }
  );
  assert.ok(action);
  for (const value of [
    "#1-1 这笔卖出赚了多少",
    "L1 这笔卖出赚了多少",
    "这笔卖出赚了多少",
    question,
  ]) {
    action.ask(value);
  }
  assert.deepEqual(calls, [question]);
  assert.equal(timelineTarget(turn, month, true), null);
  assert.equal(timelineTarget(turn, "2026-11", false), null);
  assert.equal(timelineTarget(turn, null, false), null);
  assert.equal(timelineTarget({ ...turn, answer: null }, month, false), null);
  assert.equal(
    conversationTurnSchema.safeParse({
      ...turn,
      timeline: { ...turn.timeline, selected: "#1-1" },
    }).success,
    false
  );
});

test("sales and redemptions use only their selected L number in periods and comparisons, including later pages", () => {
  const earlier = { start: "2026-12-01", end: item.date, versions: [revision] };
  const later = {
    start: "2026-12-05",
    end: "2026-12-08",
    versions: [revision],
  };
  for (const side of ["period", "earlier", "later"] as const) {
    const offset = side === "earlier" ? 6 : 0;
    const ref = `L${offset + 1}`;
    const date = side === "later" ? later.end : earlier.end;
    const timeline: ReviewTimeline = {
      kind: "window",
      offset,
      count: offset + 1,
      selected: ref,
      items: [{ ...item, date, ref, side, operation: "普通卖出" }],
    };
    const turn = answer(timeline, {
      ...base,
      ...(side === "period"
        ? { view: "contribution" as const, period: earlier }
        : {
            view: "comparison" as const,
            comparison: { earlier, later, choices: [], filter: "all" as const },
          }),
      windowRows: {
        kind: "trades",
        offset,
        choices: [offset + 1],
        selected: offset + 1,
      },
    });
    const question = `${ref} 这笔卖出赚了多少`;
    assert.equal(timelineSaleQuestion(timeline), question);
    const target = timelineTarget(turn, month, false);
    assert.ok(target);
    assert.equal(target.after, turn.id);
    assert.deepEqual(target.request(question), {
      local: true,
      historyMonth: month,
      question,
      answer: null,
    });
    assert.equal(target.request("返回时间线")?.question, "返回时间线");
    assert.equal(target.request("L2 这笔卖出赚了多少"), null);
    assert.equal(target.request("#2-9 这笔卖出赚了多少"), null);
    const fund = answer(
      {
        ...timeline,
        items: [
          { ...item, date, ref, side, book: "fund", operation: "赎回确认" },
        ],
      },
      turn.review
    );
    const trial = timelineTarget(fund, month, false);
    assert.ok(trial);
    assert.equal(trial.after, fund.id);
    const estimate = formatRedemptionQuestion(ref, terms);
    assert.deepEqual(trial.request(estimate), {
      local: true,
      historyMonth: month,
      question: estimate,
      answer: null,
    });
    assert.equal(trial.request(question), null);
    assert.equal(trial.request(formatRedemptionQuestion("L2", terms)), null);
    assert.equal(trial.request(formatRedemptionQuestion("#2-9", terms)), null);
    assert.equal(trial.request("返回时间线")?.question, "返回时间线");
    assert.equal(target.request(estimate), null);
  }
});

test("unselected, non-sale, fund and replay rows never offer a new sale check", () => {
  const sale = monthlySale("卖出");
  assert.ok(sale.timeline);
  const page = { ...sale.timeline, selected: undefined };
  for (const turn of [
    answer(page, {
      ...base,
      view: "trades",
      offset: 0,
      choices: ["#1-2", "#1-1"],
    }),
    monthlySale("买入"),
    monthlySale("卖出", "fund"),
    monthlySale("赎回", "fund"),
    monthlySale("融资卖出"),
    monthlySale("已隐藏"),
    answer(
      { ...cycle, selected: "T2" },
      {
        ...base,
        view: "cleared",
        account: 2,
        cycle: { index: 1, versions: [revision], step: 2 },
      }
    ),
  ]) {
    assert.ok(turn.timeline);
    assert.equal(timelineSaleQuestion(turn.timeline), undefined);
    const target = timelineTarget(turn, month, false);
    assert.ok(target);
    assert.equal(target.request("#1-2 这笔卖出赚了多少"), null);
    assert.equal(target.request("T2 这笔卖出赚了多少"), null);
  }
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

test("multi-cycle pages require exact movements, stable boundaries and feasible hidden steps", () => {
  const first = grouped(0);
  const second = grouped(6);
  const end = grouped(12);
  for (const page of [first, second, end]) {
    assert.ok(reviewTimelineSchema.safeParse(page).success);
  }
  function changed(
    page: ReviewTimeline,
    index: number,
    patch: Partial<TimelineItem>
  ) {
    return {
      ...page,
      items: page.items.map((r, i) => (i === index ? { ...r, ...patch } : r)),
    };
  }
  for (const invalid of [
    { ...first, cycleCount: undefined },
    { ...first, cycleCount: 1 },
    { ...first, cycleCount: 8 },
    { ...end, cycleCount: 6 },
    { ...second, offset: 0 },
    { ...second, selected: "T6" },
    { ...second, items: second.items.slice(1) },
    { ...monthly, cycleCount: 2 },
    { ...monthly, kind: "window", cycleCount: 2 },
    changed(monthly, 1, { cycleNumber: 1 }),
    changed(cycle, 0, { cycleNumber: 1 }),
    changed(first, 0, { cycleNumber: 2 }),
    changed(first, 1, { cycleNumber: undefined }),
    changed(first, 1, { phase: "减仓" }),
    changed(first, 1, { quantity: "0" }),
    changed(first, 1, { quantity: "-1e-20" }),
    changed(first, 1, { quantity: "1e-21" }),
    changed(first, 1, { quantity: "1e+99999999999999999" }),
    changed(first, 2, { after: "1e-80" }),
    changed(first, 3, { before: "1" }),
    changed(first, 3, { cycleNumber: 1 }),
    changed(first, 3, { cycleNumber: 3 }),
    changed(first, 3, { date: "2026-12-03" }),
    changed(first, 3, { account: 1 }),
    changed(first, 3, { currency: null }),
    changed(first, 4, { cycleNumber: 3 }),
    changed(second, 0, { ref: "T1" }),
    changed(second, 0, { before: "21" }),
    changed(end, 2, { phase: "减仓", after: "1", quantity: "19" }),
    // The page would need an extra earlier trade to start this many cycles.
    {
      ...second,
      count: 18,
      cycleCount: 8,
      items: second.items.map((r) => ({
        ...r,
        cycleNumber: (r.cycleNumber ?? 0) + 1,
      })),
    },
    { ...first, count: 14 },
  ]) {
    assert.equal(
      reviewTimelineSchema.safeParse(invalid).success,
      false,
      JSON.stringify(invalid)
    );
  }
});

test("cycle jumps use the nearest off-page cycle, never restart T references, and stay local", () => {
  const page = grouped(6);
  const scope = {
    ...base,
    view: "cleared" as const,
    account: 2,
    offset: 6,
    cycle: { index: 1, versions: [revision], cycleNumber: 4 },
  };
  const turn = answer(page, scope);
  const target = timelineTarget(turn, month, false);
  assert.ok(target);
  assert.equal(timelinePage(page).range, "第 7–12 笔，共 15 笔 · 共 7 次清仓");
  const [close, open] = page.items;
  assert.ok(close && open);
  assert.equal(timelineDetails(close).phase, "第 3 次 · 清仓");
  assert.equal(timelineDetails(open).phase, "第 4 次 · 建仓");
  assert.equal(timelineDetails(open).cost, undefined);
  assert.equal(timelineDetails(close).realized, undefined);
  assert.deepEqual(timelineJumps(monthly), []);
  assert.deepEqual(timelineJumps(cycle), []);
  assert.deepEqual(timelineJumps(grouped(0)), ["第4次清仓"]);
  assert.deepEqual(timelineJumps(page), ["第2次清仓", "第7次清仓"]);
  assert.deepEqual(timelineJumps(grouped(12)), ["第5次清仓"]);
  for (const q of ["T7", "T12", "上一页", "下一页", "第2次清仓", "第7次清仓"]) {
    const request = target.request(q);
    assert.ok(request);
    assert.deepEqual(
      JSON.parse(chatPayload([turn, { id: randomUUID(), ...request }]).body),
      {
        local: true,
        historyMonth: month,
        review: turn.review,
        messages: [{ role: "user", content: q }],
      }
    );
  }
  for (const q of [
    "T1",
    "T13",
    "第1次清仓",
    "第3次清仓",
    "第8次清仓",
    "第7次清仓 备注",
  ]) {
    assert.equal(target.request(q), null);
  }
  assert.equal(timelineTarget(turn, month, true), null);
  assert.equal(timelineTarget(turn, "2026-11", false), null);
  const detail = answer(
    { ...page, selected: "T7" },
    {
      ...scope,
      cycle: { index: 1, versions: [revision], step: 7 },
    }
  );
  const selected = timelineTarget(detail, month, false);
  assert.ok(selected);
  for (const value of ["T7", "第2次清仓", "上一页", "下一页"]) {
    assert.equal(selected.request(value), null);
  }
  assert.equal(selected.request("T8")?.question, "T8");
  assert.equal(selected.request("返回时间线")?.question, "返回时间线");
});

test("verified money survives re-entry, but mixed cost coverage is rejected", () => {
  const items = [1, 2].flatMap((cycleNumber) =>
    cycle.items.map((r, i) => ({
      ...r,
      ref: `T${(cycleNumber - 1) * 2 + i + 1}`,
      date: `2026-${cycleNumber === 1 ? "11" : "12"}-0${i + 1}`,
      account: cycleNumber,
      cycleNumber,
    }))
  );
  const page = { ...cycle, count: 4, cycleCount: 2, items };
  const turn = answer(page, {
    ...base,
    view: "cleared",
    account: 2,
    cycle: { index: 1, versions: [randomUUID(), revision] },
  });
  assert.ok(turn.timeline);
  assert.deepEqual(timelineJumps(turn.timeline), []);
  const [, , buy, sale] = turn.timeline.items;
  assert.ok(buy && sale);
  assert.equal(timelineDetails(buy).cost, "含费买入成本 8.0100");
  assert.equal(timelineDetails(sale).realized, "已实现盈亏 0.00");
  const partial = items.map((row) =>
    row.cycleNumber === 1
      ? row
      : {
          ...row,
          basis: undefined,
          realized: undefined,
        }
  );
  assert.equal(
    reviewTimelineSchema.safeParse({ ...page, items: partial }).success,
    false
  );
});

test("selected cycle must match the visible page for monthly and window replays", () => {
  const page = grouped(6);
  const cycleScope = { index: 1, versions: [revision], cycleNumber: 3 };
  const review = {
    ...base,
    view: "cleared" as const,
    account: 2,
    offset: 6,
    cycle: cycleScope,
  };
  const turn = answer(page, review);
  const replay = { offset: 6, cycleNumber: 3, versions: [revision] };
  const windowRows = {
    kind: "cleared" as const,
    offset: 0,
    choices: [1],
    selected: 1,
    replay,
  };
  const window = {
    ...base,
    view: "contribution" as const,
    period: { start: "2026-12-01", end: "2026-12-20", versions: [revision] },
    windowRows,
  };
  assert.ok(answer(page, window).timeline);
  for (const invalid of [
    { ...review, cycle: { ...cycleScope, cycleNumber: 7 } },
    { ...review, offset: 0 },
    {
      ...window,
      windowRows: { ...windowRows, replay: { ...replay, cycleNumber: 1 } },
    },
  ]) {
    assert.equal(
      conversationTurnSchema.safeParse({ ...turn, review: invalid }).success,
      false
    );
  }
});

const compareClosures = "对比最近3次清仓";
const returnToClosures = "返回清仓比较";
const closures: ReviewClosures = {
  limit: 3,
  currency: "CNY",
  items: [7, 6, 5].map((cycleNumber, i) => ({
    ref: `K${i + 1}`,
    source: "C2-1",
    sourceMonth: month,
    openDate: `2026-12-${cycleNumber * 2}`,
    closeDate: `2026-12-${cycleNumber * 2 + 1}`,
    cycleNumber,
    days: 1,
    buys: 1,
    sells: 1,
    profit: ["2.0100", "-1.40", null][i] ?? null,
    fee: ["0.12", "0.0300", null][i] ?? null,
  })),
};
const closureScope = {
  history: { start: "2026-12-01", end: "2026-12-31", versions: [revision] },
  account: 2,
  index: 1,
  cutoff: "2026-12-15",
  limit: 3,
  choices: ["K1", "K2", "K3"],
};
const compared = conversationTurnSchema.parse({
  id: randomUUID(),
  question: compareClosures,
  answer: "原始备注留在本机回答中",
  local: true,
  historyMonth: month,
  closures,
  review: { ...base, view: "cleared", closures: closureScope },
});

test("monthly and interval cycle timelines offer the same local comparison, including selected steps", () => {
  const monthlyCycle = answer(cycle, {
    ...base,
    view: "cleared",
    account: 2,
    cycle: { index: 1, versions: [revision] },
  });
  const period = answer(
    { ...cycle, selected: "T1" },
    {
      ...base,
      view: "contribution",
      period: closureScope.history,
      windowRows: {
        kind: "cleared",
        offset: 0,
        choices: [1],
        selected: 1,
        replay: { offset: 0, versions: [revision], step: 1 },
      },
    }
  );
  for (const turn of [monthlyCycle, period]) {
    const calls: string[] = [];
    const action = timelineAction(turn, month, false, (request, after) => {
      assert.equal(after, turn.id);
      assert.equal(request.local, true);
      assert.equal(request.historyMonth, month);
      calls.push(request.question);
    });
    assert.ok(action);
    assert.equal(action.messageId, `${turn.id}-answer`);
    assert.equal(action.comparison, compareClosures);
    for (const query of [
      compareClosures,
      returnToClosures,
      "对比最近4次清仓",
      "K1",
      "T2",
    ]) {
      action.ask(query);
    }
    assert.deepEqual(calls, [compareClosures, "T2"]);
  }
  for (const turn of [list, monthlySale("卖出"), monthlySale("赎回", "fund")]) {
    const target = timelineTarget(turn, month, false);
    assert.ok(target);
    assert.equal(target.request(compareClosures), null);
    assert.equal(target.request(returnToClosures), null);
  }
});

test("closure amounts preserve source decimals, distinguish a flat outcome and never convert unavailable money to zero", () => {
  const [gain, loss, unknown] = closures.items;
  assert.ok(gain && loss && unknown);
  assert.deepEqual(closureAmounts(gain), {
    sign: "盈",
    label: "盈利",
    profit: "+2.0100",
    fee: "0.12",
  });
  assert.deepEqual(closureAmounts(loss), {
    sign: "亏",
    label: "亏损",
    profit: "-1.40",
    fee: "0.0300",
  });
  assert.deepEqual(closureAmounts(unknown), {
    sign: "缺",
    label: "盈亏",
    profit: "未核实",
    fee: "未核实",
  });
  assert.deepEqual(closureAmounts({ profit: "0.00", fee: "0" }), {
    sign: "0",
    label: "持平",
    profit: "0.00",
    fee: "0",
  });
});

test("only visible K references on the latest same-month comparison send a local follow-up, without card money or notes", () => {
  assert.equal(historyLabel(month, compared.review), "清仓比较");
  const calls: string[] = [];
  const action = timelineAction(compared, month, false, (request, after) => {
    assert.equal(after, compared.id);
    calls.push(request.question);
    const { body } = chatPayload([compared, { ...request, id: randomUUID() }]);
    assert.deepEqual(JSON.parse(body), {
      local: true,
      historyMonth: month,
      review: compared.review,
      messages: [{ role: "user", content: request.question }],
    });
  });
  assert.ok(action);
  assert.equal(action.messageId, `${compared.id}-answer`);
  assert.equal(action.comparison, undefined);
  for (const q of [
    "K0",
    "K1",
    "K2",
    "K3",
    "K4",
    "K2 备注",
    "C2-1",
    "T1",
    "下一页",
    compareClosures,
    returnToClosures,
  ]) {
    action.ask(q);
  }
  assert.deepEqual(calls, closureScope.choices);
  for (const mode of [null, allocationMode, "2026-11"]) {
    assert.equal(timelineTarget(compared, mode, false), null);
  }
  assert.equal(timelineTarget(compared, month, true), null);
  for (const change of [
    { answer: null },
    { timeline: cycle },
    { local: undefined },
    { holdingsOnly: true as const },
    { review: undefined },
    { closures: undefined },
    { closures: { ...closures, items: closures.items.slice(0, 2) } },
    { closures: { ...closures, items: closures.items.slice().reverse() } },
  ]) {
    assert.equal(
      timelineTarget({ ...compared, ...change }, month, false),
      null
    );
  }
  const holding: ConversationTurn = {
    id: randomUUID(),
    holdingsOnly: true,
    question: "持仓",
    answer: null,
  };
  assert.deepEqual(JSON.parse(chatPayload([compared, holding]).body), {
    holdingsOnly: true,
    messages: [{ role: "user", content: "持仓" }],
  });
});

test("opening K1 keeps global T references and offers return in both the page and a step", () => {
  const page = grouped(12);
  for (const step of [undefined, 14]) {
    const detail = answer(
      { ...page, selected: step ? "T14" : undefined },
      {
        ...base,
        view: "cleared",
        closures: {
          ...closureScope,
          selected: "K1",
          replay: { month, account: 2, offset: 12, cycleNumber: 7, step },
        },
      }
    );
    const calls: string[] = [];
    const action = timelineAction(detail, month, false, (request, after) => {
      assert.equal(after, detail.id);
      calls.push(request.question);
    });
    assert.ok(action);
    assert.equal(action.comparison, returnToClosures);
    for (const q of [
      returnToClosures,
      compareClosures,
      "K2",
      "T15",
      "T1",
      "上一页",
      "返回时间线",
    ]) {
      action.ask(q);
    }
    assert.deepEqual(calls, [
      returnToClosures,
      "T15",
      step ? "返回时间线" : "上一页",
    ]);
  }
});

test("a hold comparison sends only a validated date and same-unit price for the adjacent selected sale", () => {
  const turn = monthlySale("卖出");
  const question = "假如当时没卖 #1-2，估值日 2026-12-16，按原币单价 0.5678";
  const target = timelineTarget(turn, month, false);
  assert.ok(target);
  const request = target.request(question);
  assert.deepEqual(request, {
    local: true,
    historyMonth: month,
    answer: null,
    question,
  });
  for (const q of [
    question.replace("#1-2", "#1-1"),
    question.replace("#1-2", "L2"),
    question.replace("12-16", "12-03"),
    question.replace("0.5678", "0"),
    question.replace("0.5678", "1e3"),
    `${question} 再追踪它`,
  ]) {
    assert.equal(target.request(q), null, q);
  }
  assert.equal(
    timelineTarget(monthlySale("买入"), month, false)?.request(question),
    null
  );
  assert.equal(timelineTarget(turn, "2026-11", false), null);
  const next = { ...request, id: randomUUID() };
  assert.deepEqual(
    JSON.parse(chatPayload([turn, next]).body).review,
    turn.review
  );
  const other = {
    id: randomUUID(),
    question: "你好",
    answer: "你好",
    holdingsOnly: true as const,
  };
  assert.equal(
    JSON.parse(chatPayload([turn, other, next]).body).review,
    undefined
  );
});
