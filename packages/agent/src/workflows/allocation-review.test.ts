import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  allocationChartSchema,
  chatRequestSchema,
  chatResponseSchema,
  conversationMessageSchema,
  conversationTurnSchema,
  type LedgerAccountList,
  type ReviewScope,
} from "@milo/contracts";
import { localReview } from "./local-review.js";

const importedAt = "2026-11-30T09:00:00.000Z";
const row = (n: number, currency: string | null = "CNY") => ({
  currency,
  name: `演示${n}`,
  symbol: `S${n}`,
  quantity: "1",
  marketValue: String(9 - n),
});
const sample: LedgerAccountList = {
  importedAt,
  source: "ths",
  accounts: [
    [
      row(1),
      row(2),
      row(3),
      row(4),
      row(5),
      row(6),
      row(7),
      row(8),
      row(2, "USD"),
    ],
    [row(2, "HKD")],
  ].map((holdings, i) => ({
    name: `隐私账户${i}`,
    externalId: `fund_key:hidden${i}`,
    sourceAsOf: null,
    holdingsImported: true,
    holdings,
    currency: null,
  })),
};
const unexpected = () =>
  Promise.reject(new Error("Must read only the current snapshot"));
const mode = { local: true, allocation: true } as const;
function ask(content: string, review?: ReviewScope, snapshots = [sample]) {
  const request = chatRequestSchema.parse({
    ...mode,
    review,
    messages: [{ role: "user", content }],
  });
  return localReview(
    request,
    {
      snapshots: () => Promise.resolve(snapshots),
      history: unexpected,
      journal: unexpected,
      plan: unexpected,
    },
    new AbortController().signal
  ).then((answer) => chatResponseSchema.parse(answer));
}

test("snapshot mode uses same-currency market values, a stable absolute rank and page", async () => {
  const first = await ask("查看最新持仓分布");
  assert.equal(first.allocationChart?.total, "36");
  assert.equal(first.allocationChart?.topThreePercent, "58.33");
  assert.equal(first.allocationChart?.items.length, 6);
  assert.deepEqual(first.review, {
    kind: "allocation",
    importedAt,
    currency: "CNY",
    offset: 0,
    account: undefined,
    selected: undefined,
  });
  assert.ok(!JSON.stringify(first).includes("hidden"));
  assert.ok(!JSON.stringify(first).includes("隐私"));
  const next = await ask("下一页", first.review);
  assert.equal(next.allocationChart?.items.at(0)?.rank, 7);
  const detail = await ask("h７ 的占比呢？", next.review);
  assert.equal(detail.allocationChart?.selected, 7);
  assert.ok(detail.text.includes("S7"));
  const same = await ask("它的数量呢", detail.review);
  assert.equal(same.allocationChart?.selected, 7);
  const back = await ask("返回分布", same.review);
  assert.deepEqual(back.allocationChart, next.allocationChart);
  assert.deepEqual(
    (await ask("上一页", back.review)).allocationChart,
    first.allocationChart
  );
  assert.equal(
    (await ask("前三大持仓占比", next.review)).allocationChart?.offset,
    0
  );
  assert.equal((await ask("H8", first.review)).allocationChart?.offset, 6);
  assert.equal((await ask("下一页", next.review)).allocationChart, undefined);
  assert.equal((await ask("上一页", first.review)).allocationChart, undefined);
});

test("account changes reset currency and rank, currency changes keep the account", async () => {
  const usd = await ask("第一个账户只看美元");
  assert.equal(usd.allocationChart?.currency, "USD");
  assert.equal(usd.allocationChart?.account, 1);
  const cny = await ask("只看 CNY", usd.review);
  assert.equal(cny.allocationChart?.currency, "CNY");
  assert.equal(cny.allocationChart?.account, 1);
  const account = await ask("账户2", cny.review);
  assert.equal(account.allocationChart?.account, 2);
  assert.equal(account.allocationChart?.currency, "HKD");
  const all = await ask("全部账户", account.review);
  assert.equal(all.allocationChart?.account, undefined);
  assert.equal(all.allocationChart?.currency, "CNY");
  assert.equal(
    (await ask("只看港币", all.review)).allocationChart?.currency,
    "HKD"
  );
  const unknown = structuredClone(sample);
  unknown.accounts[0]?.holdings.push(row(9, null));
  const missing = await ask("只看币种未知", undefined, [unknown]);
  assert.equal(missing.allocationChart?.items[0]?.account, 1);
  assert.equal(missing.allocationChart?.total, null);
});

test("a refreshed snapshot invalidates prior selectors until the owner opens the latest chart", async () => {
  const old = await ask("账户2");
  const current = {
    ...sample,
    accounts: [...sample.accounts].reverse(),
    importedAt: "2026-11-30T10:00:00.000Z",
  };
  const stale = await ask("H1", old.review, [current, sample]);
  assert.ok(stale.text.includes("持仓已更新"));
  assert.equal(stale.allocationChart, undefined);
  assert.equal(
    (await ask("账户2", stale.review, [current])).allocationChart,
    undefined
  );
  const refresh = await ask("查看最新持仓分布", stale.review, [current]);
  assert.equal(refresh.allocationChart?.importedAt, current.importedAt);
  assert.equal(refresh.allocationChart?.account, undefined);
  assert.equal(
    (await ask("账户2", refresh.review, [current])).allocationChart?.currency,
    "CNY"
  );
  assert.equal((await ask("持仓分布", old.review, [])).review, undefined);
});

test("unsupported or ambiguous operations never silently select new holdings", async () => {
  const { review } = await ask("持仓集中度");
  const invalid = [
    "账户0",
    "账户3",
    "账户1和账户2",
    "账户1全部账户",
    "只看 USD 和 CNY",
    "只看 JPY",
    "H1和H2",
    "H0",
    "H9",
    "H1的买入成本",
    "这只",
    "昨日持仓分布",
    "H1 账户2",
    "下一页 H1",
    "只看不存在的股票",
    "11月持仓分布",
    "请按持仓分布下单",
  ];
  const replies = await Promise.all(invalid.map((q) => ask(q, review)));
  for (const [i, reply] of replies.entries()) {
    assert.equal(reply.allocationChart, undefined, invalid[i]);
    assert.deepEqual(reply.review, review);
  }
  assert.equal((await ask("H1")).allocationChart, undefined);
});

test("rejects chart/selection mismatches, mixed chat modes and untrusted chart data", async () => {
  const response = await ask("持仓分布");
  const chart = response.allocationChart;
  assert.ok(chart);
  const base = { id: randomUUID(), question: "查看持仓分布", ...mode };
  const turn = {
    ...base,
    answer: response.text,
    allocationChart: chart,
    review: response.review,
  };
  assert.ok(conversationTurnSchema.safeParse(turn).success);
  const request = {
    ...mode,
    messages: [{ role: "user", content: base.question }],
    review: response.review,
  };
  for (const patch of [
    { holdingsOnly: true },
    { historyMonth: "2026-12" },
    { local: undefined },
  ]) {
    assert.ok(!chatRequestSchema.safeParse({ ...request, ...patch }).success);
    assert.ok(
      !conversationMessageSchema.safeParse({ ...base, after: null, ...patch })
        .success
    );
    assert.ok(!conversationTurnSchema.safeParse({ ...turn, ...patch }).success);
  }
  assert.ok(
    !chatRequestSchema.safeParse({ ...request, allocation: undefined }).success
  );
  assert.ok(
    !conversationTurnSchema.safeParse({ ...turn, answer: null }).success
  );
  assert.ok(
    !conversationTurnSchema.safeParse({ ...turn, allocation: undefined })
      .success
  );
  assert.ok(
    !chatResponseSchema.safeParse({ ...response, review: undefined }).success
  );
  assert.ok(!chatResponseSchema.safeParse({ ...response, curves: [] }).success);
  for (const patch of [
    { importedAt: "2026-12-01T00:00:00Z" },
    { account: 1 },
    { currency: "USD" },
    { selected: 1 },
    { offset: 6 },
    { offset: 1 },
  ]) {
    assert.ok(
      !chatResponseSchema.safeParse({
        ...response,
        review: { ...response.review, ...patch },
      }).success
    );
  }
  for (const patch of [
    { total: "0" },
    { topThreePercent: "110.00" },
    { largestPercent: "0.01" },
    { currencies: ["CNY", "CNY"] },
    { count: 5 },
    { selected: 8 },
    { account: 3 },
    { currency: "unknown", currencies: ["unknown"] },
  ]) {
    assert.ok(!allocationChartSchema.safeParse({ ...chart, ...patch }).success);
  }
});

test("an initial trial request opens a chart without applying an unverified rank", async () => {
  const replies = await Promise.all([ask("调仓试算"), ask("试算 H1 调至 10%")]);
  for (const result of replies) {
    assert.ok(result.text.includes("请在图中"));
    assert.equal(result.allocationChart?.total, "36");
    assert.equal(result.allocationChart?.selected, undefined);
    assert.equal(result.allocationChart?.scenario, undefined);
  }
  const named = structuredClone(sample);
  const stock = named.accounts[0]?.holdings[0];
  assert.ok(stock);
  stock.name = "我爱我家";
  const answer = await ask("我爱我家调到10%", undefined, [named]);
  assert.equal(answer.allocationChart?.scenario?.cash, "4.4");
});

test("adjusting an absolute H number on page two never changes the underlying snapshot", async () => {
  const original = await ask("账户1只看人民币");
  const up = await ask("试算 Ｈ７ 调至 ５０％", original.review);
  const chart = up.allocationChart;
  assert.ok(chart?.scenario, up.text);
  assert.equal(chart.offset, 6);
  assert.equal(chart.selected, 7);
  assert.equal(chart.account, 1);
  assert.equal(chart.items[0]?.marketValue, "2");
  assert.deepEqual(chart.scenario, {
    targetPercent: "50",
    targetValue: "18",
    delta: "16",
    cash: "0",
    topThreeAfter: "72.06",
  });
  const down = await ask("那 1% 呢？", up.review);
  assert.deepEqual(down.allocationChart?.scenario, {
    targetPercent: "1",
    targetValue: "0.36",
    delta: "-1.64",
    cash: "1.64",
    topThreeAfter: "58.33",
  });
  const zero = await ask("假设把它的仓位降到0%，会怎么样？", down.review);
  assert.equal(zero.allocationChart?.scenario?.cash, "2");
  const back = await ask("返回分布", zero.review);
  assert.deepEqual(
    back.allocationChart,
    (await ask("下一页", original.review)).allocationChart
  );
  const fresh = await ask("查看最新持仓分布", up.review);
  assert.equal(fresh.allocationChart?.total, "36");
  assert.equal(fresh.allocationChart?.scenario, undefined);
  assert.equal(fresh.allocationChart?.selected, undefined);
  assert.ok(!JSON.stringify(up).includes("hidden"));
  assert.ok(!JSON.stringify(up).includes("隐私"));
});

test("a full name or exact code resolves only in the selected account and currency", async () => {
  const first = await ask("假设把演示1降到 10%");
  assert.equal(first.allocationChart?.selected, 1, first.text);
  assert.equal(first.allocationChart?.scenario?.cash, "4.4");
  const more = await ask("再提高到30%", first.review);
  assert.equal(more.allocationChart?.scenario?.delta, "2.8");
  const conflict = await ask("把S2调到10%");
  assert.equal(conflict.allocationChart, undefined);
  assert.ok(conflict.text.includes("多项"));
  const usd = await ask("第一个账户只看美元", first.review);
  const position = await ask("把s2调至10.1234%", usd.review);
  assert.equal(position.allocationChart?.currency, "USD");
  assert.equal(position.allocationChart?.account, 1);
  assert.equal(position.allocationChart?.scenario?.targetValue, "0.708638");
  const other = await ask("账户2 把S2调至10%", usd.review);
  assert.equal(other.allocationChart?.currency, "HKD");
  assert.equal(other.allocationChart?.account, 2);
  const missing = await ask("把S1调到20%", usd.review);
  assert.equal(missing.allocationChart, undefined);
});

test("no guess for ambiguous adjustments, unsupported actions, stale ranks or unconfirmed scope", async () => {
  const { review } = await ask("持仓分布");
  const selected = await ask("H1", review);
  const invalid = [
    "把H1和H2降至10%",
    "把H1降至10%，再把H2调到5%",
    "H1调至3.00001%",
    "H1调至100.0001%",
    "把H1调到-1%",
    "把H1调到01%",
    "H1调至1e1%",
    "H1调至10",
    "把H1调到20%后下单",
    "取消把H1降到10%",
    "H0调至10%",
    "H9调至10%",
    "把H1降低10%",
    "调至10%并跟踪中芯国际",
    "调至10%后再下单",
    "把H1提高到10%",
    "把H1降到90%",
    "账户2 H1调至20%",
    "把H1调至10股",
    "把演示调到10%",
    "把S100调到10%",
    "如果调到20%会盈利多少",
  ];
  const replies = await Promise.all(
    invalid.map((q) => ask(q, selected.review))
  );
  for (const [i, r] of replies.entries()) {
    assert.equal(r.allocationChart?.scenario, undefined, invalid[i]);
    assert.ok(!r.text.includes("目标市值"), invalid[i]);
  }
  assert.equal(
    (await ask("试算 H1 调至 10%")).allocationChart?.scenario,
    undefined
  );
  assert.equal(
    (await ask("那10%呢", review)).allocationChart?.scenario,
    undefined
  );
  const stale = await ask("再调至5%", selected.review, [
    { ...sample, importedAt: "2026-12-01T00:00:00Z" },
  ]);
  assert.ok(stale.text.includes("持仓已更新"));
  assert.equal(stale.allocationChart, undefined);
});

test("saved scenarios require a valid selected item, percentages and cash direction, not a new review scope", async () => {
  const result = await ask("把S1调到10%");
  const chart = result.allocationChart;
  assert.ok(chart?.scenario);
  const turn = {
    ...mode,
    id: randomUUID(),
    question: "把S1调到10%",
    answer: result.text,
    review: result.review,
    allocationChart: chart,
  };
  assert.ok(conversationTurnSchema.safeParse(turn).success);
  assert.ok(
    !conversationTurnSchema.safeParse({
      ...turn,
      local: undefined,
      allocation: undefined,
    }).success
  );
  for (const changes of [
    { targetPercent: "-10" },
    { delta: "+1" },
    { targetValue: "-10" },
    { targetValue: "0" },
    { targetPercent: "0" },
    { cash: "0" },
    { topThreeAfter: "101.00" },
    { account: "private" },
  ]) {
    assert.ok(
      !allocationChartSchema.safeParse({
        ...chart,
        scenario: { ...chart.scenario, ...changes },
      }).success
    );
  }
  assert.ok(
    !allocationChartSchema.safeParse({ ...chart, selected: undefined }).success
  );
  assert.ok(
    !allocationChartSchema.safeParse({
      ...chart,
      currency: "ZZZ",
      currencies: ["ZZZ"],
    }).success
  );
  assert.ok(
    !chatRequestSchema.safeParse({
      ...mode,
      messages: [{ role: "user", content: "再调到5%" }],
      review: { ...result.review, scenario: chart.scenario },
    }).success
  );
});
