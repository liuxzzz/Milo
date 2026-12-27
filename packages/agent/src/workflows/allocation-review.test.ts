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
