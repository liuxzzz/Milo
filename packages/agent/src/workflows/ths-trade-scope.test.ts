import assert from "node:assert/strict";
import test from "node:test";
import {
  type ChatResponse,
  chatRequestSchema,
  chatResponseSchema,
  thsMonthSchema,
} from "@milo/contracts";
import { localReview } from "./local-review.js";

const date = "2026-03-20";
const buy = {
  date,
  symbol: "000012",
  name: "示例股份",
  operation: "买入",
  quantity: "100",
  price: "10",
  amount: "1000",
  fee: "1",
  cost: null,
  note: "仅单笔可见",
};
const stock = {
  externalId: "manual_id:A",
  name: "模拟股票账户",
  kind: "stock",
  sourceAsOf: null,
  currency: "CNY",
  cash: null,
  daily: [],
  profit: null,
  transactions: [
    buy,
    buy,
    { ...buy, symbol: "000013", name: "远山股份" },
    { ...buy, symbol: "000014", name: "南山一年持有A" },
  ],
  cleared: [],
};
const fund = {
  ...stock,
  externalId: "fund:F",
  name: "模拟基金账户",
  kind: "fund",
  cleared: null,
  transactions: [
    {
      ...buy,
      name: "明月基金",
      symbol: "000022",
      operation: "申购",
      fee: null,
      note: null,
    },
  ],
};
const data = {
  ...thsMonthSchema.parse({
    month: "2026-03",
    through: date,
    accounts: [stock, fund],
  }),
  revision: "04aeecf3-99ac-4da0-a737-a499bbe2fd58",
  importedAt: "2026-03-20T00:00:00.000Z",
};
const never = () => assert.fail("unexpected dependency");
async function ask(content: string, prior?: ChatResponse) {
  return chatResponseSchema.parse(
    await localReview(
      chatRequestSchema.parse({
        local: true,
        historyMonth: data.month,
        review: prior?.review,
        messages: [{ role: "user", content }],
      }),
      {
        history: () => Promise.resolve(data),
        journal: never,
        snapshots: never,
        plan: never,
      },
      new AbortController().signal,
      date
    )
  );
}

for (const [filter, ref] of [
  ["只看基金账户", "#2-1"],
  ["只看账户2", "#2-1"],
  ["只看远山股份", "#1-3"],
] as const) {
  test(`ordinal and date-based fee requests retain the monthly filter ${filter}`, async () => {
    const list = await ask(filter, await ask("交易流水"));
    assert.deepEqual(
      list.timeline?.items.map((r) => r.ref),
      [ref]
    );
    const questions = [
      "第一笔的手续费和备注",
      "最近一笔手续费",
      "最早一笔手续费",
    ];
    const details = await Promise.all(questions.map((q) => ask(q, list)));
    for (const detail of details) {
      assert.equal(detail.timeline?.selected, ref, detail.text);
      assert.ok(
        detail.text.includes(ref === "#2-1" ? "费用 未提供" : "费用 1")
      );
      assert.ok(
        detail.text.includes(ref === "#2-1" ? "备注　未提供" : "仅单笔可见")
      );
    }
  });
}

test("same-day clarification includes only the previously filtered security", async () => {
  const list = await ask("只看示例股份", await ask("交易流水"));
  const reply = await ask("第一笔的手续费和备注", list);
  assert.ok(reply.review?.kind === "ths");
  assert.deepEqual(reply.review.choices, ["#1-1", "#1-2"]);
  assert.ok(reply.text.includes("无法判断同日先后"));
  assert.ok(!reply.text.includes("仅单笔可见"));
});

test("an explicit account and security can replace a monthly asset filter", async () => {
  const list = await ask("只看基金账户", await ask("交易流水"));
  const detail = await ask("账户1的远山股份第一笔手续费", list);
  assert.ok(detail.review?.kind === "ths");
  assert.deepEqual(detail.review.choices, ["#1-3"]);
  assert.ok(detail.text.includes("仅单笔可见"));
});

test("a full security name containing a date-like phrase works in a list or a follow-up", async () => {
  const unfiltered = await ask("交易流水");
  const code = await ask("只看000022", unfiltered);
  const replies = await Promise.all([
    ask("只看明月基金", unfiltered),
    ask("明月基金的交易流水"),
    ask("明月基金的交易时间线"),
    ask("查明月基金的交易流水"),
  ]);
  for (const reply of replies) {
    assert.deepEqual(reply.timeline, code.timeline, reply.text);
    assert.deepEqual(reply.review, code.review);
  }
  assert.equal(
    (await ask("第一笔的手续费和备注", replies[0])).timeline?.selected,
    "#2-1"
  );
  const named = await ask("只看南山一年持有a", unfiltered);
  assert.deepEqual(
    named.timeline?.items.map((r) => r.ref),
    ["#1-4"],
    named.text
  );
});

test("real dates alongside a security name still select the requested days", async () => {
  const day = await ask("3月20日明月基金的交易流水");
  assert.equal(day.timeline?.kind, "window", day.text);
  assert.deepEqual(
    day.timeline.items.map((r) => r.ref),
    ["L1"]
  );
  assert.ok(day.review?.kind === "ths");
  assert.equal(day.review.period?.start, date);
  assert.equal(day.review.period?.end, date);
  const pair = await ask("3月19日和3月20日明月基金的交易流水");
  assert.ok(pair.review?.kind === "ths" && pair.review.comparison, pair.text);
  assert.equal(pair.timeline?.items[0]?.side, "later");
  assert.equal(pair.timeline?.count, 1);
});

test("partial names, conflicting scopes and extra dates cannot yield another security's rows", async () => {
  const list = await ask("交易流水");
  const other = await ask("账户1的明月基金交易流水", list);
  assert.ok(other.text.includes("证券全名或完整代码"), other.text);
  assert.equal(other.timeline, undefined);
  const invalid = [
    "只看明月",
    "明月的交易流水",
    "只看明月科技",
    "只看明月基金乙",
    "只看明月基金和未知证券",
    "明天明月基金的交易流水",
    "3月32日明月基金的交易流水",
    "3月20日到明月基金的交易流水",
    "3月19日和明月基金和明天的交易流水",
  ];
  for (const reply of await Promise.all(invalid.map((q) => ask(q, list)))) {
    assert.equal(reply.timeline, undefined, reply.text);
    assert.ok(!(reply.text.includes("#1-") || reply.text.includes("#2-")));
  }
});
