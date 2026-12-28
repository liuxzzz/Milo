import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type ChatResponse,
  chatRequestSchema,
  chatResponseSchema,
  type StoredThsMonth,
  type ThsHistoryAccount,
  thsMonthSchema,
} from "@milo/contracts";
import { localReview } from "./local-review.js";

const never = () => assert.fail("unexpected dependency");
const day = (n: number) => `2026-03-${String(n).padStart(2, "0")}`;
const symbol = "000012";
const name = "示例股份";
const buy = {
  date: day(1),
  symbol,
  name,
  operation: "买入",
  quantity: "100",
  price: "10",
  amount: "1000",
  fee: "1",
  cost: "896202",
  note: "仅单笔可见",
};
const stock: ThsHistoryAccount = {
  externalId: "private-id",
  name: "private-account",
  kind: "stock",
  sourceAsOf: null,
  currency: "CNY",
  cash: null,
  daily: [],
  profit: "98",
  transactions: Array.from({ length: 8 }, (_, i) => ({
    ...buy,
    date: day(i + 1),
  })),
  cleared: [],
};
const fund: ThsHistoryAccount = {
  ...stock,
  externalId: "other-id",
  kind: "fund",
  currency: null,
  cleared: null,
  transactions: [
    {
      ...buy,
      name: "演示基金",
      symbol: "000022",
      operation: "申购",
      date: day(9),
      price: null,
      fee: null,
      quantity: null,
    },
  ],
};
function month(...accounts: ThsHistoryAccount[]): StoredThsMonth {
  return {
    ...thsMonthSchema.parse({ month: "2026-03", through: day(20), accounts }),
    revision: randomUUID(),
    importedAt: "2026-03-20T00:00:00.000Z",
  };
}
const data = month(stock, fund);
const closed = month({
  ...stock,
  transactions: [
    buy,
    { ...buy, operation: "卖出", price: "11", amount: "1100", date: day(8) },
  ],
  cleared: [
    {
      name,
      symbol,
      openDate: day(1),
      closeDate: day(8),
      profit: "98",
      fee: "2",
      buyPrice: "10",
      sellPrice: "11",
      cycleCount: 1,
    },
  ],
});
async function ask(q: string, prior?: ChatResponse, current = data) {
  const result = chatResponseSchema.parse(
    await localReview(
      chatRequestSchema.parse({
        local: true,
        historyMonth: current.month,
        review: prior?.review,
        messages: [{ role: "user", content: q }],
      }),
      {
        history: () => Promise.resolve(current),
        journal: never,
        snapshots: never,
        plan: never,
      },
      new AbortController().signal,
      day(20)
    )
  );
  return result;
}
function chart(reply: ChatResponse) {
  assert.ok(reply.timeline, reply.text);
  return reply.timeline;
}
const hidden = /private-|896202|仅单笔可见|other-id/u;

test("month timeline retains source numbers, null fund fields and account filters across detail, return and paging", async () => {
  const all = await ask("交易时间线");
  const t = chart(all);
  assert.equal(t.kind, "month");
  assert.equal(t.count, 9);
  const [start] = t.items;
  assert.ok(start);
  assert.deepEqual(
    [
      start.ref,
      start.book,
      start.currency,
      start.fee,
      start.price,
      start.quantity,
    ],
    ["#2-1", "fund", null, null, null, null]
  );
  assert.doesNotMatch(JSON.stringify(t), hidden);
  assert.deepEqual(chart(await ask("交易时间轴")), t);
  assert.deepEqual(chart(await ask("打开交易时间线")), t);
  const first = await ask("只看第一个账户的示例股份", all);
  assert.equal(chart(first).count, 8);
  assert.equal(chart(first).items[0]?.ref, "#1-8");
  assert.ok((await ask("上一页", first)).text.includes("第一页"));
  const second = await ask("下一页", first);
  assert.deepEqual(
    chart(second).items.map((r) => r.ref),
    ["#1-2", "#1-1"]
  );
  assert.ok((await ask("下一页", second)).text.includes("最后一页"));
  const detail = await ask("#1-2 的费用和备注", second);
  assert.ok(detail.text.includes("仅单笔可见"));
  assert.deepEqual(chart(detail), { ...chart(second), selected: "#1-2" });
  const next = await ask("#1-1", detail);
  assert.deepEqual(chart(await ask("本页第2笔", detail)), chart(next));
  assert.equal(chart(next).selected, "#1-1");
  const back = await ask("返回时间线", next);
  assert.deepEqual(chart(back), chart(second));
  assert.deepEqual(chart(await ask("上一页", back)), chart(first));
  assert.equal((await ask("#1-8", second)).timeline, undefined);
  const stale = await ask("返回时间线", next, month(stock, fund));
  assert.ok(stale.text.includes("已更新") && !stale.timeline && !stale.review);
});
test("a page ordinal after a detail still addresses the displayed page", async () => {
  const page = await ask("下一页", await ask("交易时间线"));
  const detail = await ask("列表第二笔", page);
  assert.equal(chart(detail).selected, "#1-2");
  const questions = [
    "本页的第一笔的手续费和备注",
    "列表的第一笔",
    "本页 第 1 笔 的 手续费",
  ];
  const results = await Promise.all(questions.map((q) => ask(q, detail)));
  for (const result of results) {
    assert.deepEqual(chart(result), { ...chart(page), selected: "#1-3" });
  }
  assert.deepEqual(chart(await ask("返回时间线", results[0])), chart(page));
  assert.deepEqual(chart(await ask("该笔的手续费", detail)), chart(detail));
  const invalid = ["#1-4", "本页第4笔", "本页第一笔基金的手续费"];
  for (const answer of await Promise.all(invalid.map((q) => ask(q, detail)))) {
    assert.equal(answer.timeline, undefined);
    assert.doesNotMatch(answer.text, hidden);
  }
});
test("sensitive source labels and same-day duplicates never introduce inferred stages or hidden text", async () => {
  const unsafe = {
    ...buy,
    name: "private-account",
    symbol: "private-id",
    operation: "买入\n`",
  };
  const reply = await ask(
    "交易时间线",
    undefined,
    month({ ...stock, transactions: [unsafe, unsafe] })
  );
  const t = chart(reply);
  assert.equal(t.items.length, 2);
  assert.doesNotMatch(reply.text, hidden);
  assert.doesNotMatch(JSON.stringify(t), hidden);
  for (const row of t.items) {
    assert.ok(row.label.includes("已隐藏"));
    assert.equal(row.phase, undefined);
    assert.equal(row.operation, "买入");
  }
});
test("period and comparison timelines preserve sides, original selections and offsets on a round trip", async () => {
  const period = await ask("2026年3月1日到3月8日的交易时间线");
  assert.equal(chart(period).kind, "window");
  assert.ok(chart(period).items.every((r) => r.side === "period"));
  const second = await ask("下一页", period);
  assert.deepEqual(
    chart(second).items.map((r) => r.ref),
    ["L7", "L8"]
  );
  const selected = await ask("L8 的备注", second);
  assert.ok(selected.text.includes("仅单笔可见"));
  assert.equal(chart(selected).selected, "L8");
  const back = await ask("返回时间线", selected);
  assert.deepEqual(chart(back), chart(second));
  assert.deepEqual(chart(await ask("上一页", back)), chart(period));
  const both = await ask("2026年3月1日和2026年3月8日的交易时间轴");
  assert.deepEqual(
    chart(both).items.map((r) => [r.ref, r.date, r.side]),
    [
      ["L1", day(8), "later"],
      ["L2", day(1), "earlier"],
    ]
  );
  const single = await ask("L2", both);
  assert.equal(chart(single).selected, "L2");
  assert.deepEqual(chart(await ask("返回交易时间线", single)), chart(both));
});
test("cycle questions, C, D and L selections lead to the same verified holding interval", async () => {
  const query = (q: string, prior?: ChatResponse) => ask(q, prior, closed);
  const first = await query("最近一次清仓的交易时间线");
  const t = chart(first);
  assert.equal(t.kind, "cycle");
  assert.deepEqual(
    t.items.map((r) => [r.phase, r.before, r.after, r.realized]),
    [
      ["建仓", "0", "100", undefined],
      ["清仓", "100", "0", "98.00"],
    ]
  );
  const list = await query("清仓记录");
  const sales = await query("2026年3月8日的卖出流水");
  const exits = await query("2026年3月8日的清仓记录");
  const variants = await Promise.all([
    query("从建仓到清仓的交易时间线"),
    query("C1-1 的时间线", list),
    query("D1 的交易时间线", exits),
    query("L1 的时间线", sales),
  ]);
  for (const item of variants) {
    assert.deepEqual(chart(item).items, t.items);
  }
  const selected = await query("T2 的费用", first);
  assert.equal(chart(selected).selected, "T2");
  assert.equal(chart(await query("T1时间线", selected)).selected, "T1");
  assert.deepEqual(chart(await query("交易时间线", selected)), t);
});
test("a timeline must match one local report, its source page, its type and date bounds", async () => {
  const all = await ask("交易时间线");
  const t = chart(all);
  const [first, ...rest] = t.items;
  assert.ok(first);
  for (const invalid of [
    { ...all, review: undefined },
    { ...all, draftId: randomUUID() },
    ...[
      { selected: "#1-1" },
      { count: 1 },
      { offset: 6 },
      { items: [...rest, first] },
      { items: [{ ...first, date: "2026-04-01" }, ...rest] },
      { items: [{ ...first, account: 1 }, ...rest] },
      { items: [{ ...first, note: "unexpected" }, ...rest] },
      { items: [{ ...first, realized: "0.00" }, ...rest] },
    ].map((change) => ({ ...all, timeline: { ...t, ...change } })),
  ]) {
    assert.equal(chatResponseSchema.safeParse(invalid).success, false);
  }
});

test("old page offsets outside the current page boundaries prompt a fresh query", async () => {
  const pages = await Promise.all([
    ask("交易时间线"),
    ask("2026年3月1日到3月8日的交易时间线"),
  ]);
  const replies = await Promise.all(
    pages.map((page) => {
      const s = page.review;
      assert.ok(s?.kind === "ths");
      const review = s.windowRows
        ? { ...s, windowRows: { ...s.windowRows, offset: 1 } }
        : { ...s, offset: 1 };
      return ask("返回流水时间线", { ...page, review });
    })
  );
  for (const reply of replies) {
    assert.ok(
      reply.text.includes("页码无效") && !reply.timeline && !reply.review,
      reply.text
    );
  }
});

test("resuming a stale selection cannot put a detail on the wrong page or bind a replay to a different revision", async () => {
  const list = await ask("交易时间线");
  const detail = await ask("#2-1", list);
  assert.ok(detail.review?.kind === "ths");
  const legacy = {
    ...detail,
    review: { ...detail.review, offset: 0, timelineOrigin: undefined },
  };
  assert.equal(chart(await ask("返回时间线", legacy)).selected, undefined);
  const window = await ask("2026年3月1日到3月8日的交易时间线");
  const w = window.review;
  assert.ok(w?.kind === "ths" && w.windowRows);
  const changed = {
    ...window,
    review: { ...w, windowRows: { ...w.windowRows, choices: [1] } },
  };
  const reply = await ask("L1", changed);
  assert.ok(reply.text.includes("不符") && !reply.timeline && !reply.review);
  const cycle = await ask("最近一次清仓的交易时间线", undefined, closed);
  assert.ok(cycle.review?.kind === "ths");
  for (const patch of [
    { account: 2 },
    { revision: randomUUID() },
    { entry: 1 },
  ]) {
    assert.equal(
      chatResponseSchema.safeParse({
        ...cycle,
        review: { ...cycle.review, ...patch },
      }).success,
      false
    );
  }
});

for (const [question, operation, otherDate] of [
  ["最近一笔买入", "买入", day(1)],
  ["最早一笔卖出", "卖出", day(8)],
  ["最近一笔成交", "买入", day(1)],
] as const) {
  test(`monthly ${question} pages a tied day without renumbering or dropping filters`, async () => {
    const match = { ...buy, date: day(4), operation };
    const other = { ...stock, externalId: "other-id", transactions: [match] };
    const target = {
      ...stock,
      transactions: [
        { ...match, date: otherDate },
        { ...match, operation: "转入" },
        { ...match, name: "其他股票", symbol: "000123" },
        ...Array.from({ length: 7 }, (_, i) => ({
          ...match,
          operation: i === 6 ? `证券${operation}成交` : operation,
          quantity: String(i + 1),
          note: `核对第${i + 1}条`,
        })),
      ],
    };
    const pinned = month(other, target);
    const query = (q: string, prior?: ChatResponse) => ask(q, prior, pinned);
    const first = await query(`账户2的示例股份${question}`);
    assert.ok(first.text.includes("无法判断同日先后"));
    assert.equal(chart(first).count, 7);
    assert.deepEqual(
      chart(first).items.map((r) => r.ref),
      ["#2-4", "#2-5", "#2-6", "#2-7", "#2-8", "#2-9"]
    );
    const last = await query("下一页", first);
    assert.equal(chart(last).offset, 6);
    assert.deepEqual(
      chart(last).items.map((r) => r.ref),
      ["#2-10"]
    );
    assert.ok(!last.text.includes("核对第"));
    assert.ok((await query("下一页", last)).text.includes("最后一页"));
    const detail = await query("#2-10 的费用和备注", last);
    assert.ok(detail.text.includes("核对第7条"));
    assert.deepEqual(chart(detail), { ...chart(last), selected: "#2-10" });
    assert.deepEqual(chart(await query("本页第一笔", last)), chart(detail));
    const back = await query("返回时间线", detail);
    assert.deepEqual(chart(back), chart(last));
    assert.deepEqual(chart(await query("上一页", back)), chart(first));
    const offPage = await query("#2-4", last);
    assert.equal(offPage.timeline, undefined);
    assert.ok(!offPage.text.includes("核对第"));
    const changed = await ask("返回时间线", detail, month(other, target));
    assert.ok(
      changed.text.includes("已更新") && !changed.timeline && !changed.review
    );
  });
}

test("narrowing tied fund redemptions keeps the day, operation and original references", async () => {
  const sale = { ...buy, date: day(9), operation: "赎回" };
  const items = [{ symbol, name, market: "SH", type: "ETF", profit: null }];
  const target = {
    ...fund,
    currency: "CNY",
    transactions: [
      { ...sale, date: day(8) },
      ...Array.from({ length: 6 }, () => sale),
      { ...sale, operation: "申购" },
      { ...sale, operation: "基金赎回确认" },
    ],
    attribution: {
      total: null,
      days: [{ date: day(9), items, profit: null }],
      items,
    },
  };
  const pinned = month(
    {
      ...fund,
      externalId: "another-fund",
      transactions: [{ ...sale, name: "其他基金", symbol: "008765" }],
    },
    target
  );
  const query = (q: string, prior?: ChatResponse) => ask(q, prior, pinned);
  const all = await query("最近一笔赎回");
  assert.equal(chart(all).count, 8);
  const first = await query("只看账户2", all);
  assert.equal(chart(first).count, 7);
  assert.equal(chart(first).items[0]?.ref, "#2-2");
  const other = await query("#1-1", all);
  const narrowed = await query("只看账户2", other);
  assert.deepEqual(chart(narrowed), chart(first));
  assert.equal((await query("只看账户2的这只", other)).timeline, undefined);
  const last = await query("下一页", first);
  assert.deepEqual(
    chart(last).items.map((r) => r.ref),
    ["#2-9"]
  );
  assert.deepEqual(chart(await query("下一页", narrowed)), chart(last));
  const selected = await query("本页的第一笔", last);
  assert.equal(chart(selected).selected, "#2-9");
  assert.equal(chart(selected).redemptionBlocked, true);
  assert.deepEqual(chart(await query("返回时间线", selected)), chart(last));
  const one = await query("只看账户1", last);
  assert.equal(chart(one).count, 1);
  assert.deepEqual(chart(await query("只看账户1", selected)), chart(one));
  assert.equal(chart(await query("所选月交易流水", last)).count, 10);
});

test("account changes from a tied detail keep a security requested on the original list", async () => {
  const sale = { ...buy, date: day(9), operation: "赎回" };
  const pinned = month(
    { ...fund, externalId: "another-fund", transactions: [sale] },
    {
      ...fund,
      transactions: [{ ...sale, symbol: "008765", name: "其他基金" }, sale],
    }
  );
  const all = await ask("000012最近一笔赎回", undefined, pinned);
  assert.equal(chart(all).count, 2);
  const item = await ask("#1-1", all, pinned);
  const filtered = await ask("只看第二个账户", item, pinned);
  assert.deepEqual(
    chart(filtered).items.map((r) => r.ref),
    ["#2-2"]
  );
  const stale = await ask("只看账户2", item, {
    ...pinned,
    revision: randomUUID(),
  });
  assert.ok(stale.text.includes("已更新") && !stale.timeline && !stale.review);
});

test("a monthly candidate page rejects a conflicting action or type", async () => {
  const pinned = month({ ...stock, transactions: [buy, buy] });
  const first = await ask("最近一笔买入", undefined, pinned);
  const scope = first.review;
  assert.ok(scope?.kind === "ths" && scope.tradeDay);
  for (const filter of [
    { tradeDay: { ...scope.tradeDay, operation: "卖出" } },
    { asset: "fund" },
  ]) {
    assert.equal(
      chatResponseSchema.safeParse({
        ...first,
        review: { ...scope, ...filter },
      }).success,
      false
    );
  }
});

test("an account label matching a fill stays redacted on a filtered timeline", async () => {
  const pinned = month({
    ...stock,
    name: "证券买入",
    transactions: [buy, { ...buy, operation: "证券买入成交" }],
  });
  const first = await ask("最近一笔买入", undefined, pinned);
  assert.equal(chart(first).items[1]?.operation, "含敏感信息，已隐藏");
  const selected = await ask("#1-2", first, pinned);
  assert.equal(chart(selected).selected, "#1-2");
  assert.ok(!JSON.stringify(selected).includes("证券买入"));
});

test("a full monthly ledger retains five-digit references and validates the candidate day", async () => {
  const pinned = month({
    ...stock,
    transactions: Array.from({ length: 10_000 }, () => buy),
  });
  const first = await ask("最近一笔买入", undefined, pinned);
  assert.equal(chart(first).count, 10_000);
  const scope = first.review;
  assert.ok(scope?.kind === "ths" && scope.tradeDay);
  const last = await ask(
    "下一页",
    {
      ...first,
      review: {
        ...scope,
        offset: 9990,
        choices: Array.from({ length: 6 }, (_, i) => `#1-${9991 + i}`),
      },
    },
    pinned
  );
  assert.deepEqual(
    chart(last).items.map((r) => r.ref),
    ["#1-9997", "#1-9998", "#1-9999", "#1-10000"]
  );
  const selected = await ask("#1-10000", last, pinned);
  assert.deepEqual(chart(selected), { ...chart(last), selected: "#1-10000" });
  assert.deepEqual(
    chart(await ask("返回时间线", selected, pinned)),
    chart(last)
  );
  for (const date of [day(2), "2026-02-01"]) {
    assert.equal(
      chatResponseSchema.safeParse({
        ...first,
        review: { ...scope, tradeDay: { ...scope.tradeDay, date } },
      }).success,
      false
    );
  }
});

test("a window page ordinal accepts a possessive or spaces and remains local to the page", async () => {
  const first = await ask("3月1日到8日的交易时间线");
  const second = await ask("下一页", first);
  const item = await ask("L8", second);
  const valid = [
    "本页的第一笔的手续费和备注",
    "列表的第一笔",
    "本页 第 1 笔 的 手续费",
  ];
  const invalid = ["本页的第三笔", "本页的第一笔和L8", "本页的第1笔卖出"];
  const selected = await Promise.all(valid.map((q) => ask(q, item)));
  const rejected = await Promise.all(invalid.map((q) => ask(q, item)));
  for (const result of selected) {
    assert.deepEqual(chart(result), { ...chart(second), selected: "L7" });
    assert.ok(result.text.includes("#1-2"));
  }
  for (const reply of rejected) {
    assert.equal(reply.timeline, undefined);
    assert.doesNotMatch(reply.text, hidden);
  }
});
