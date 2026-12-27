import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type ChatResponse,
  chatResponseSchema,
  type StoredThsMonth,
  type ThsHistoryAccount,
  thsMonthSchema,
} from "@milo/contracts";
import { staleHistory } from "./ths-cycle-evidence.js";
import type { PeriodTurn } from "./ths-period-review.js";
import { windowCycle } from "./ths-window-cycle.js";
import type { WindowScope } from "./ths-window-query.js";
import { type WindowSource, windowRows } from "./ths-window-rows.js";

const security = { name: "青山制造", symbol: "001234" };
const openDate = "2026-09-01";
const closeDate = "2026-11-02";
const hidden = /private-|同名账本|其他账户|周期外|999888/u;
const close = {
  ...security,
  openDate,
  closeDate,
  cycleCount: 1,
  buyPrice: "10",
  sellPrice: "10",
  fee: "13",
  profit: "-13",
  note: "完成计划",
};

function trade(
  date: string,
  qty: number,
  price: number,
  fee: number,
  note: string | null = null
) {
  return {
    ...security,
    date,
    operation: qty > 0 ? "买入" : "卖出",
    quantity: String(Math.abs(qty)),
    price: String(price),
    fee: String(fee),
    amount: String(-qty * price - fee),
    cost: "999888",
    note,
  };
}

function book(
  id: string,
  transactions: ThsHistoryAccount["transactions"] = []
): ThsHistoryAccount {
  return {
    externalId: `fund_key:private-${id}`,
    name: "同名账本",
    sourceAsOf: null,
    kind: "stock",
    currency: "CNY",
    daily: [],
    cash: null,
    cleared: [],
    transactions,
    profit: null,
  };
}

function month(
  through: string,
  ...accounts: ThsHistoryAccount[]
): StoredThsMonth {
  return {
    ...thsMonthSchema.parse({ month: through.slice(0, 7), through, accounts }),
    revision: randomUUID(),
    importedAt: `${through}T10:00:00.000Z`,
  };
}

function sample(closed = [close]) {
  const sep = month(
    "2026-09-30",
    book("B", [trade(openDate, 100, 5, 1, "其他账户")]),
    book("A", [
      trade("2026-09-25", -100, 12, 2, "先卖一部分"),
      trade(openDate, 400, 10, 4),
    ])
  );
  const oct = month(
    "2026-10-31",
    book("A", [
      trade("2026-10-12", -100, 11, 1, "再次减仓"),
      trade("2026-10-13", 100, 10, 1, "private-directory"),
      trade("2026-10-14", 100, 10, 1),
      trade("2026-10-15", -100, 10, 1),
    ])
  );
  const nov = month("2026-11-30", book("B"), book("C"), {
    ...book("A", [
      trade("2026-11-12", 50, 11, 1, "周期外"),
      trade(closeDate, -300, 9, 3, "全部退出"),
    ]),
    cleared: [{ ...close, symbol: "600111", name: "其他证券" }, ...closed],
  });
  const data = month("2026-12-16", book("A"), book("directory"));
  const earlier = {
    start: "2026-09-20",
    end: "2026-09-30",
    versions: [sep.revision],
  };
  const later = {
    start: "2026-11-01",
    end: "2026-11-03",
    versions: [nov.revision],
  };
  const windows: WindowSource[] = [
    { ...earlier, months: [sep], side: "earlier" },
    { ...later, months: [nov], side: "later" },
  ];
  const scope: WindowScope = {
    kind: "ths",
    view: "comparison",
    month: data.month,
    revision: data.revision,
    account: 1,
    symbol: security.symbol,
    comparison: { earlier, later, filter: "gainToLoss", choices: [1] },
    windowRows: { kind: "trades", choices: [1, 2], offset: 0, selected: 2 },
  };
  const all = [sep, oct, nov];
  const turn: PeriodTurn = {
    signal: new AbortController().signal,
    today: data.through,
    data,
    prior: scope,
    readRange: (first, last) => {
      assert.deepEqual([first, last], [sep.month, nov.month]);
      return Promise.resolve(all);
    },
  };
  const result = windowRows(data, windows, {
    symbol: security.symbol,
    account: 1,
  });
  if (typeof result === "string") {
    return assert.fail(result);
  }
  const [, sale] = result.trades;
  assert.ok(sale);
  const ask = async (q: string, current = scope, source: PeriodTurn = turn) =>
    checked(
      await windowCycle(
        source,
        current,
        {
          directory: data,
          windows,
          items: result.trades,
          warnings: result.warnings,
        },
        sale,
        q
      )
    );
  return {
    ask,
    scope,
    turn,
    windows,
    sale,
    sep,
    oct,
    nov,
    closing: result.closings[0],
  };
}

function checked(response: ChatResponse) {
  assert.doesNotMatch(JSON.stringify(response), hidden);
  return chatResponseSchema.parse(response);
}
function resume({ review, text }: ChatResponse): WindowScope {
  assert.ok(review?.kind === "ths" && review.windowRows?.replay, text);
  return { ...review, windowRows: review.windowRows };
}

test("a first-period sale resolves against a later closing by account identity, including intervening fills", async () => {
  const { ask, scope, sep, oct, nov } = sample();
  const answer = await ask("这笔卖出盈亏");
  const first = resume(answer);
  assert.deepEqual(first.comparison, scope.comparison);
  assert.equal(first.month, "2026-12");
  assert.equal(first.windowRows.selected, 2);
  assert.deepEqual(first.windowRows.replay, {
    offset: 0,
    step: 2,
    versions: [sep.revision, oct.revision, nov.revision],
  });
  for (const word of [
    "L2",
    "前期",
    "当前账户 1",
    "原月报 2026-09",
    "#2-1",
    "清仓在后期",
    "2026-11 原月报",
    "C3-2",
    "分摊成本 1001.00",
    "已实现盈亏 197.00",
    "先卖一部分",
  ]) {
    assert.ok(answer.text.includes(word), answer.text);
  }
  const gap = await ask("T3 赚了多少钱", first);
  assert.ok(gap.text.includes("原月报 2026-10 · 流水 #1-1"));
  assert.ok(gap.text.includes("已实现盈亏 98.00"));
  assert.equal(resume(gap).windowRows.replay?.step, 3);
  const follow = await ask("这笔的费用和备注呢", resume(gap));
  assert.ok(follow.text.includes("再次减仓") && follow.text.includes("费用 1"));
  const original = await ask("L2 的备注", resume(gap));
  assert.equal(resume(original).windowRows.replay?.step, 2);
  assert.ok(original.text.includes("先卖一部分"));
  assert.ok((await ask("T4", first)).text.includes("含敏感信息，已隐藏"));
  assert.ok((await ask("下一页", first)).text.includes("完整复盘"));
  const full = await ask("完整复盘", first);
  assert.ok(full.text.includes("费用合计 13.00，已实现盈亏 -13.00"));
  assert.ok(full.text.includes("不代表区间盈亏"));
  assert.ok(full.text.includes("完成计划"));
  const next = await ask("下一页", resume(full));
  assert.ok(next.text.includes("T7") && next.text.includes("全部退出"));
  assert.equal(resume(next).windowRows.replay?.offset, 6);
  assert.equal(resume(next).windowRows.offset, 0);
  const last = await ask("下一页", resume(next));
  assert.equal(resume(last).windowRows.replay?.offset, 6);
});

test("a window detail keeps its list selection and displays the right cycle page across reordered accounts", async () => {
  const { ask } = sample();
  const first = await ask("完整复盘");
  assert.deepEqual(
    first.timeline?.items.map((item) => item.account),
    [2, 2, 1, 1, 1, 1]
  );
  const detail = await ask("T7", resume(first));
  const state = resume(detail);
  assert.equal(state.windowRows.replay?.offset, 6);
  assert.equal(state.windowRows.replay?.step, 7);
  assert.equal(state.windowRows.offset, 0);
  assert.equal(state.windowRows.selected, 2);
  assert.equal(detail.timeline?.count, 7);
  assert.equal(detail.timeline?.offset, 6);
  assert.equal(detail.timeline?.selected, "T7");
  assert.deepEqual(detail.timeline?.items, [
    {
      account: 3,
      book: "stock",
      currency: "CNY",
      ref: "T7",
      label: "青山制造 001234",
      date: closeDate,
      operation: "卖出",
      quantity: "300",
      price: "9",
      amount: "2697",
      fee: "3",
      phase: "清仓",
      before: "300",
      after: "0",
      basis: "3003.00",
      realized: "-306.00",
    },
  ]);
  const page = await ask("返回时间线", state);
  assert.equal(resume(page).windowRows.replay?.step, undefined);
  assert.equal(page.timeline?.selected, undefined);
  assert.deepEqual(page.timeline?.items, detail.timeline?.items);
  assert.deepEqual(
    (await ask("上一页", resume(page))).timeline,
    first.timeline
  );
  assert.deepEqual((await ask("完整复盘", state)).timeline, first.timeline);
  const before = await ask("上一页", resume(first));
  assert.equal(before.timeline, undefined);
  assert.ok(before.text.includes("第一页"));
  assert.deepEqual(before.review, first.review);
});

test("two windows in the same month use the pinned book only and reject non-sale rows", async () => {
  const first = "2026-12-01";
  const second = "2026-12-11";
  const data = month("2026-12-16", {
    ...book("A", [trade(first, 100, 10, 1), trade(second, -100, 12, 2)]),
    cleared: [
      {
        ...close,
        openDate: first,
        closeDate: second,
        sellPrice: "12",
        profit: "197",
        fee: "3",
      },
    ],
  });
  const earlier = { start: first, end: first, versions: [data.revision] };
  const later = { start: second, end: second, versions: [data.revision] };
  const windows: WindowSource[] = [
    { ...earlier, side: "earlier", months: [data] },
    { ...later, side: "later", months: [data] },
  ];
  const scope: WindowScope = {
    kind: "ths",
    view: "comparison",
    month: data.month,
    revision: data.revision,
    comparison: { earlier, later, filter: "all", choices: [1] },
    windowRows: { kind: "trades", offset: 0, choices: [1, 2], selected: 1 },
  };
  const turn: PeriodTurn = {
    data,
    prior: scope,
    today: data.through,
    signal: new AbortController().signal,
    readRange: () => assert.fail("unexpected cross-month read"),
  };
  const rows = windowRows(data, windows, {});
  assert.ok(typeof rows !== "string");
  const [sale, buy] = rows.trades;
  assert.ok(sale && buy);
  const context = {
    directory: data,
    windows,
    items: rows.trades,
    warnings: rows.warnings,
  };
  const answer = checked(
    await windowCycle(turn, scope, context, sale, "这笔卖出盈亏")
  );
  assert.ok(answer.text.includes("已实现盈亏 197.00"));
  assert.deepEqual(resume(answer).windowRows.replay?.versions, [data.revision]);
  const unsupported = checked(
    await windowCycle(
      turn,
      { ...scope, windowRows: { ...scope.windowRows, selected: 2 } },
      context,
      buy,
      "这笔卖出盈亏"
    )
  );
  assert.ok(unsupported.text.includes("普通卖出"));
  assert.ok(!unsupported.text.includes("197.00"));
});

test("a single-day closing uses D numbers and preserves the selected month and report view", async () => {
  const { turn, scope, closing, nov } = sample();
  assert.ok(closing);
  const period = { start: closeDate, end: closeDate, versions: [nov.revision] };
  const selected: WindowScope = {
    ...scope,
    view: "positions",
    comparison: undefined,
    period,
    windowRows: { kind: "cleared", offset: 0, choices: [1], selected: 1 },
  };
  const result = checked(
    await windowCycle(
      turn,
      selected,
      {
        directory: turn.data,
        windows: [{ side: "period", ...period, months: [nov] }],
        items: [closing],
        warnings: [],
      },
      { ...closing, side: "period" },
      "完整复盘"
    )
  );
  assert.ok(result.text.includes("D1") && result.text.includes("C3-2"));
  assert.equal(resume(result).view, "positions");
  assert.equal(resume(result).windowRows.kind, "cleared");
  assert.deepEqual(resume(result).period, period);
});

test("missing, refreshed or conflicting monthly evidence cannot be stitched together", async () => {
  const { ask, turn, scope, sep, oct, nov } = sample();
  const missing = await ask("完整复盘", scope, {
    ...turn,
    readRange: async () => [sep, nov],
  });
  assert.ok(missing.text.includes("缺少完整月报（2026-10）"));
  assert.ok(!missing.text.includes("已实现盈亏"));
  const first = await ask("完整复盘");
  const changed = (m: StoredThsMonth) => ({ ...m, revision: randomUUID() });
  const stale = await Promise.all([
    ask("这笔卖出盈亏", scope, {
      ...turn,
      readRange: async () => [changed(sep), oct, nov],
    }),
    ask("T3", resume(first), {
      ...turn,
      readRange: async () => [sep, changed(oct), nov],
    }),
    ask("下一页", resume(first), {
      ...turn,
      readRange: async () => [sep, oct, changed(nov)],
    }),
  ]);
  for (const answer of stale) {
    assert.deepEqual(answer, { text: staleHistory });
  }
});

test("no sale is attributed to a grouped, ambiguous or absent clearing", async () => {
  const results = await Promise.all([
    sample([]).ask("这笔卖出盈亏"),
    sample([close, close]).ask("这笔卖出盈亏"),
    sample([{ ...close, cycleCount: 2 }]).ask("完整复盘"),
    sample([{ ...close, closeDate: "2026-11-11" }]).ask("完整复盘"),
  ]);
  for (const answer of results) {
    assert.ok(
      answer.text.includes("未找到唯一") || answer.text.includes("汇总了 2 次")
    );
    assert.ok(!answer.text.includes("分摊成本"));
  }
  const mismatch = await sample([{ ...close, fee: "99" }]).ask("这笔卖出盈亏");
  assert.ok(mismatch.text.includes("费用合计与清仓总费用核对不一致"));
  assert.ok(!mismatch.text.includes("197.00"));
  assert.equal(mismatch.timeline?.selected, "T2");
  assert.equal(mismatch.timeline?.items[1]?.phase, "减仓");
  assert.equal(mismatch.timeline?.items[1]?.after, "300");
  assert.ok(
    mismatch.timeline?.items.every(
      (item) => item.basis === undefined && item.realized === undefined
    )
  );
});

test("ambiguous numbers and unrelated filters cannot select or advance a step", async () => {
  const { ask } = sample();
  const original = resume(await ask("完整复盘"));
  const replies = await Promise.all(
    ["T0", "T200", "T2和T3", "D2", "L3", "T1 #1-2", "未知代码T1"].map((q) =>
      ask(q, original)
    )
  );
  for (const reply of replies) {
    assert.deepEqual(reply.review, original);
    assert.ok(!reply.text.includes("分摊成本"));
  }
});
