import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type ChatResponse,
  chatRequestSchema,
  chatResponseSchema,
  type LedgerAccountList,
  type StoredThsMonth,
  type ThsHistoryAccount,
  thsMonthSchema,
} from "@milo/contracts";
import { localReview } from "./local-review.js";

const today = "2026-12-09";
const stock = { name: "青山制造", symbol: "001234" };
const equity = { ...stock, market: "SZ", type: "stock", profit: "44" };
const identity = {
  externalId: "fund_key:private",
  name: "private-name",
  currency: "CNY",
};
const buy = {
  ...stock,
  operation: "买入",
  date: "2026-12-01",
  quantity: "200",
  price: "10.5",
  fee: "3",
  cost: "888888",
  note: "private-note",
  amount: "-2103",
};
const sale = {
  ...buy,
  operation: "卖出",
  date: "2026-12-03",
  quantity: "100",
  price: "11.5",
  fee: "2",
  amount: "1148",
};
const account: ThsHistoryAccount = {
  ...identity,
  kind: "stock",
  sourceAsOf: null,
  profit: "44",
  cleared: [],
  transactions: [sale, buy],
  cash: {
    startAsset: "6000",
    endAsset: null,
    moneyIn: null,
    moneyOut: null,
    bonus: null,
    profit: "44",
  },
  daily: [
    {
      date: "2026-12-04",
      asset: "6500",
      profit: "44",
      netAsset: null,
      netValue: null,
    },
  ],
  attribution: {
    total: "44",
    items: [equity],
    days: [{ date: "2026-12-04", profit: "44", items: [equity] }],
  },
};
function month(through: string, accounts: ThsHistoryAccount[]): StoredThsMonth {
  return {
    ...thsMonthSchema.parse({ month: through.slice(0, 7), through, accounts }),
    revision: randomUUID(),
    importedAt: `${through}T08:00:00.000Z`,
  };
}
const december = month(today, [account]);
const novemberBook = {
  ...account,
  transactions: [
    { ...buy, date: "2026-11-30", quantity: "5", amount: "-55.5" },
  ],
  daily: [],
  cash: null,
  attribution: { total: null, items: [], days: [] },
};
const november = month("2026-11-30", [
  { ...novemberBook, externalId: "fund_key:other", transactions: [] },
  novemberBook,
]);
const stable = {
  symbol: "600002",
  name: "海岸工业",
  currency: "CNY",
  quantity: "100",
  marketValue: "2000",
  costPrice: "18",
};
function snapshot(opening: boolean): LedgerAccountList {
  const day = opening ? "2026-11-30" : "2026-12-04";
  return {
    source: "ths",
    importedAt: `${day}T09:00:00.000Z`,
    accounts: [
      {
        ...identity,
        sourceAsOf: `${day} 15:00:00`,
        holdingsImported: true,
        totalAsset: opening ? "6000" : "6500",
        holdings: [
          {
            ...stock,
            quantity: opening ? "100" : "200",
            marketValue: opening ? "1000" : "2400",
            costPrice: opening ? "9" : "10.01",
            currency: "CNY",
          },
          { ...stable, marketValue: opening ? "2000" : "2055" },
        ],
      },
    ],
  };
}
const pair = [snapshot(false), snapshot(true)];
const question = "12月1日到12月4日仓位变化";
const hidden = /private|888888|fund_key|777777/u;
const never = () => assert.fail("unexpected CSV, portfolio or model access");
interface Options {
  anchor?: StoredThsMonth;
  months?: StoredThsMonth[];
  reads?: string[][];
  snapshots?: LedgerAccountList[];
}
async function ask(text: string, prior?: ChatResponse, options: Options = {}) {
  const {
    snapshots = pair,
    months = [november, december],
    anchor = december,
  } = options;
  const request = chatRequestSchema.parse({
    messages: [{ role: "user", content: text }],
    review: prior?.review,
    local: true,
    historyMonth: anchor.month,
  });
  const result = chatResponseSchema.parse(
    await localReview(
      request,
      {
        history: () => Promise.resolve(anchor),
        historyRange: (first, last) =>
          Promise.resolve(
            months.filter((m) => m.month >= first && m.month <= last)
          ),
        positionSnapshots: (start, end) => {
          options.reads?.push([start, end]);
          return Promise.resolve(snapshots);
        },
        snapshots: never,
        plan: never,
        journal: never,
      },
      new AbortController().signal,
      today
    )
  );
  assert.doesNotMatch(JSON.stringify(result), hidden);
  return result;
}
function scope(result: ChatResponse) {
  assert.ok(result.review?.kind === "ths", result.text);
  return result.review;
}

function saleMonth(book = account) {
  const anchor = month("2026-12-04", [book]);
  return { anchor, months: [november, anchor], reads: [] as string[][] };
}

test("monthly reduction uses all fills, pins the import and returns to the original page", async () => {
  const source = saleMonth();
  const list = await ask("所选月交易流水", undefined, source);
  const detail = await ask("#1-1", list, source);
  assert.deepEqual(source.reads, []);
  const check = await ask("#1-1 这笔卖出赚了多少", detail, source);
  assert.deepEqual(source.reads, [["2026-12-01", "2026-12-04"]]);
  assert.equal(scope(check).saleSnapshotAt, pair[0]?.importedAt);
  assert.equal(check.timeline?.selected, "#1-1");
  for (const part of [
    "卖出净额 1148.00",
    "分摊成本 1001.00",
    "已实现盈亏 +147.00",
    "剩余成本 2002.00",
    "300 → 200",
    "费用 2",
    "2026-11-30",
    "2026-12-04",
    "10.01",
    "未追溯此前交易",
    "CNY",
    "含敏感信息，已隐藏",
  ]) {
    assert.ok(check.text.includes(part), check.text);
  }
  assert.ok(
    !(check.text.includes("44.00") || check.text.includes("单笔记录无法核实"))
  );
  const note = await ask("这笔备注呢", check, source);
  assert.equal(scope(note).saleSnapshotAt, scope(check).saleSnapshotAt);
  const again = await ask("赚了多少？", note, source);
  assert.ok(again.text.includes("已实现盈亏 +147.00"), again.text);
  const back = await ask("返回时间线", again, source);
  assert.equal(scope(back).saleSnapshotAt, undefined);
  assert.deepEqual(back.timeline, list.timeline);
  const changed = [
    { ...snapshot(false), importedAt: "2026-12-08T09:00:00Z" },
    snapshot(true),
  ];
  await Promise.all(
    [changed, []].map(async (snapshots) => {
      const stale = await ask("分摊成本呢", note, { ...source, snapshots });
      assert.ok(stale.text.includes("快照已更新"), stale.text);
      assert.equal(stale.review, undefined);
      assert.ok(!stale.text.includes("147.00"));
    })
  );
});

test("monthly sale declines partial, stale, conflicting and unordered evidence", async () => {
  const wrong = snapshot(false);
  const holding = wrong.accounts[0]?.holdings[0];
  assert.ok(holding);
  holding.costPrice = "10.02";
  const duplicate = snapshot(false);
  const [ambiguous] = duplicate.accounts;
  const [original] = ambiguous?.holdings ?? [];
  assert.ok(ambiguous && original);
  ambiguous.holdings.push({ ...original, quantity: "800" });
  const transfer = { ...buy, operation: "证券转入", symbol: null };
  const cases: [ThsHistoryAccount, LedgerAccountList[], string][] = [
    [account, [duplicate, ...pair], "期末"],
    [{ ...account, transactions: [sale, buy, transfer] }, pair, "代码"],
    [
      {
        ...account,
        attribution: {
          total: "44",
          items: [{ ...equity, market: "HK" }],
          days: [],
        },
      },
      pair,
      "市场",
    ],
    [{ ...account, currency: "HKD" }, pair, "币种"],
    [account, [snapshot(false)], "期初"],
    [account, [snapshot(true)], "期末"],
    [account, [wrong, snapshot(true)], "单位成本与账本不一致"],
    [{ ...account, currency: "XXX" }, pair, "币种"],
    [
      { ...account, transactions: [sale, { ...buy, date: sale.date }] },
      pair,
      "同日多笔",
    ],
    [{ ...account, transactions: [sale, { ...buy, fee: null }] }, pair, "费用"],
    [
      { ...account, transactions: [sale, buy, { ...buy, symbol: null }] },
      pair,
      "代码",
    ],
    [
      {
        ...account,
        attribution: {
          total: "44",
          items: [{ ...equity, type: "fund" }],
          days: [],
        },
      },
      pair,
      "品种",
    ],
  ];
  await Promise.all(
    cases.map(async ([book, snapshots, reason]) => {
      const source = { ...saleMonth(book), snapshots };
      const list = await ask("所选月交易流水", undefined, source);
      const answer = await ask("#1-1 这笔卖出赚了多少", list, source);
      assert.ok(answer.text.includes(reason), answer.text);
      assert.ok(
        !(answer.text.includes("147.00") || answer.text.includes("1001.00"))
      );
      assert.equal(scope(answer).saleSnapshotAt, undefined);
    })
  );
});

test("unidentified security movements prevent both an apparently balanced position and a partial-sale price", async () => {
  await Promise.all(
    [null, "--", "未知", "N/A"].map(async (symbol) => {
      const unidentified = { ...buy, symbol, name: null, date: "2026-12-02" };
      const source = saleMonth({
        ...account,
        transactions: [sale, buy, unidentified],
      });
      const chart = await ask("青山制造仓位变化图", undefined, source);
      assert.equal(chart.positionChart?.items[0]?.data, null, chart.text);
      assert.ok(
        chart.text.includes("缺少代码") && !chart.text.includes("数量核对一致"),
        chart.text
      );
      const list = await ask("所选月交易流水", undefined, source);
      assert.equal(list.timeline?.count, 3);
      const result = await ask("#1-1 这笔卖出赚了多少", list, source);
      assert.ok(
        result.text.includes("缺少代码") && !result.text.includes("147.00"),
        result.text
      );
    })
  );
});

test("a clearly identified cash deposit does not count as a trade", async () => {
  const deposit = {
    ...buy,
    operation: "银证转入",
    quantity: "0.00",
    symbol: null,
    name: null,
    price: null,
    cost: null,
    fee: null,
  };
  const source = saleMonth({ ...account, transactions: [sale, buy, deposit] });
  const check = await ask("最近一笔卖出赚了多少", undefined, source);
  assert.ok(check.text.includes("已实现盈亏 +147.00"), check.text);
  assert.ok(check.text.includes("共 2 笔"));
  const chart = await ask("青山制造仓位变化图", undefined, source);
  assert.ok(chart.positionChart?.items[0]?.data?.reconciled, chart.text);
  assert.ok(!chart.text.includes("缺少可核实的证券代码"));
});

test("a buy or fund record cannot supply an equity sale", async () => {
  const source = saleMonth();
  const list = await ask("所选月交易流水", undefined, source);
  const buyDetail = await ask("#1-2 盈亏", list, source);
  assert.equal(scope(buyDetail).entry, 2);
  assert.deepEqual(source.reads, []);
  const fund = saleMonth({ ...account, kind: "fund", cleared: null });
  const funds = await ask("所选月交易流水", undefined, fund);
  const result = await ask("#1-1 盈亏", funds, fund);
  assert.equal(scope(result).saleSnapshotAt, undefined);
  assert.deepEqual(fund.reads, []);
});

test("position list → one open holding → contribution → trades stays on local sources", async () => {
  const list = await ask(question);
  assert.deepEqual(scope(list).position?.choices, [1, 2]);
  assert.ok(
    list.text.includes("P1") &&
      list.text.includes("加仓、减仓") &&
      list.text.includes("期末数量 200")
  );
  const result = await ask("P1", list);
  assert.equal(scope(result).symbol, stock.symbol);
  assert.deepEqual(scope(result).period, scope(list).period);
  for (const expected of [
    "净买入 100",
    "加仓 1 次，减仓 1 次",
    "100 → 300",
    "300 → 200",
    "6000 的 16.67%",
    "6500 的 36.92%",
    "+20.26 个百分点",
    "市值变化 +1400.00",
    "数量变化贡献 +1000.00",
    "单位市值变化贡献 +400.00",
    "期末剩余成本 2002.00",
    "单位成本 10.01",
    "与期末账本单位成本核对一致",
  ]) {
    assert.ok(result.text.includes(expected), result.text);
  }
  const held = await ask("这只股票还剩多少？", result);
  assert.equal(scope(held).symbol, stock.symbol);
  const contribution = await ask("这只股票的收益归因呢", held);
  assert.equal(scope(contribution).view, "contribution");
  assert.deepEqual(scope(contribution).period, scope(list).period);
  assert.equal(contribution.charts?.[0]?.items[0]?.amount, "44");
  const same = await ask("这只股票有没有加仓？", contribution);
  assert.equal(scope(same).symbol, stock.symbol);
  const limited = await ask("它的流水", same);
  assert.ok(
    limited.text.includes("L1") && limited.text.includes("2026-12-03"),
    limited.text
  );
  assert.equal(scope(limited).windowRows?.kind, "trades");
  assert.equal(scope(limited).view, "positions");
  const trades = await ask("所选月交易流水", same);
  assert.equal(scope(trades).view, "trades");
  assert.equal(scope(trades).period, undefined);
});
test("missing, unknown or intraday stamps never turn the latest quote into the closing position", async () => {
  const current = snapshot(false);
  const [book] = current.accounts;
  assert.ok(book);
  book.sourceAsOf = null;
  book.currency = null;
  for (const h of book.holdings) {
    h.currency = null;
  }
  const result = await ask("青山制造未清仓的股票单位成本呢", undefined, {
    snapshots: [current],
  });
  for (const expected of [
    "账本时点未知",
    "最新快照",
    "账本单位成本 10.01",
    "期末持仓未核实",
    "无法确认区间加减仓",
    "币种未知",
  ]) {
    assert.ok(result.text.includes(expected), result.text);
  }
  assert.ok(!(result.text.includes("%") || result.text.includes("复算")));
  const csv = structuredClone(current);
  csv.source = "csv";
  const other = await ask("001234的仓位", undefined, {
    snapshots: [csv, snapshot(true)],
  });
  assert.ok(
    other.text.includes("净买入 100") &&
      !other.text.includes("10.01") &&
      !other.text.includes("6000")
  );
  const noData = await ask("青山制造持仓", undefined, { snapshots: [] });
  assert.ok(
    noData.text.includes("没有可匹配") && !noData.text.includes("复算")
  );
});
test("date switching, in-period buys and monthly revisions are pinned by account identity", async () => {
  const weekly = await ask("这周我到底加仓了吗？");
  assert.equal(scope(weekly).period?.start, "2026-12-07");
  const one = await ask("只看青山制造", weekly);
  assert.ok(
    one.text.includes("未查到买卖") && !one.text.includes("净买入 100")
  );
  const last = await ask("上周呢", one);
  assert.equal(scope(last).account, 1);
  assert.deepEqual(scope(last).period?.versions, [
    november.revision,
    december.revision,
  ]);
  assert.ok(last.text.includes("净买入 105"));
  const missing = await ask("上周仓位变化", undefined, { months: [december] });
  assert.ok(missing.text.includes("缺少完整月报（2026-11）"));
  const changed = await ask("还剩多少", last, {
    months: [{ ...november, revision: randomUUID() }, december],
  });
  assert.ok(changed.text.includes("相关月报已更新"));
  const gone = await ask("上周青山制造仓位变化", undefined, {
    months: [
      month("2026-11-30", [
        { ...novemberBook, externalId: "other", transactions: [] },
      ]),
      december,
    ],
  });
  assert.ok(
    gone.text.includes("部分月份缺少") && !gone.text.includes("净买入")
  );
});
test("a holding without fills can explain a valuation change but cannot invent a purchase", async () => {
  const fixed = await ask(`海岸工业${question}`);
  assert.equal(scope(fixed).symbol, stable.symbol);
  for (const expected of [
    "未查到买卖流水",
    "单位市值变化贡献 +55.00",
    "数量变化贡献 0.00",
    "-1.72 个百分点",
  ]) {
    assert.ok(fixed.text.includes(expected), fixed.text);
  }
  assert.ok(!fixed.text.includes("加仓 1 次"));
  const quote = await ask(
    "仓位增加是主动买入还是市价变化？",
    await ask(`001234 ${question}`)
  );
  assert.ok(quote.text.includes("市值变化"), quote.text);
});
test("only displayed page choices survive, and a snapshot replacement invalidates earlier choices", async () => {
  const snapshots = structuredClone(pair);
  const [current] = snapshots;
  const accountRow = current?.accounts[0];
  assert.ok(current && accountRow);
  for (let i = 0; i < 5; i += 1) {
    accountRow.holdings.push({
      ...stable,
      symbol: `60011${i}`,
      name: `测试${i}`,
    });
  }
  const list = await ask(question, undefined, { snapshots });
  assert.deepEqual(scope(list).position?.choices, [1, 2, 3, 4, 5]);
  const page = await ask("下一页", list, { snapshots });
  assert.deepEqual(scope(page).position?.choices, [6, 7]);
  const bad = await ask("P1", page, { snapshots });
  assert.ok(bad.text.includes("上一页"));
  assert.equal(
    scope(await ask("查看P6", page, { snapshots })).symbol,
    "600113"
  );
  current.importedAt = "2026-12-04T10:00:00.000Z";
  const stale = await ask("P6", page, { snapshots });
  assert.ok(stale.text.includes("快照已更新") && !stale.review);
});
test("unknown targets, conflicting markets and non-equity instruments cannot become entire-portfolio answers", async () => {
  const list = await ask(question);
  for (const result of await Promise.all(
    [
      "只看陌生证券",
      "只看555555",
      "这只股票还剩多少？",
      "P1和P2",
      "账户8的仓位",
    ].map((q) => ask(q, list))
  )) {
    assert.ok(!result.text.includes("净买入"), result.text);
  }
  const anchor = structuredClone(december);
  const report = anchor.accounts[0]?.attribution;
  assert.ok(report);
  report.items.push({ ...equity, market: "HK" });
  assert.ok(
    (await ask("青山制造持仓", undefined, { anchor })).text.includes(
      "不同名称或市场"
    )
  );
  report.items = [{ ...equity, type: "fund" }];
  assert.ok(
    (await ask("青山制造持仓", undefined, { anchor })).text.includes(
      "并非明确的股票"
    )
  );
});

test("a position chart keeps its original list and routes the exact security to ledger rows and attribution", async () => {
  const first = await ask("12月1日到12月4日的仓位变化图");
  const chart = first.positionChart;
  assert.equal(chart?.kind, "list", first.text);
  assert.deepEqual(
    chart.items.map((r) => r.ref),
    ["P1", "P2"]
  );
  assert.deepEqual(
    chart.items.map((r) => r.data?.steps),
    [[], []]
  );
  const detail = await ask("P1 的仓位变化图", first);
  assert.equal(detail.positionChart?.kind, "detail", detail.text);
  assert.equal(detail.positionChart.canReturn, true);
  const again = await ask("账户总资产影响了多少个百分点", detail);
  assert.deepEqual(again.positionChart, detail.positionChart);
  const back = await ask("返回仓位图", again);
  assert.deepEqual(back.positionChart, chart);
  const metric = await ask("这只股票的收益归因", detail);
  assert.equal(metric.charts?.[0]?.items[0]?.amount, "44", metric.text);
  assert.equal(metric.positionChart, undefined);
  const trades = await ask("这只股票的交易流水", detail);
  assert.equal(trades.timeline?.kind, "window", trades.text);
  assert.equal(trades.positionChart, undefined);
  assert.equal(scope(trades).symbol, stock.symbol);
  const returned = await ask("返回仓位", trades);
  assert.deepEqual(returned.positionChart, detail.positionChart);
  assert.deepEqual((await ask("返回仓位图", returned)).positionChart, chart);
});

test("returning to the chart rejects origins that no longer identify the same page, account and security", async () => {
  const anchor = month(today, [
    account,
    { ...account, externalId: "fund_key:other", transactions: [] },
  ]);
  const query = (q: string, last?: ChatResponse) => ask(q, last, { anchor });
  const detail = await query("P1", await query(question));
  const prior = scope(detail);
  const { position } = prior;
  const origin = position?.origin;
  assert.ok(position && origin);
  const replies = await Promise.all(
    [
      { ...prior, account: 2 },
      { ...prior, symbol: stable.symbol },
      ...[{ selected: 2 }, { choices: [1] }, { choices: [1, 2, 3] }].map(
        (patch) => ({
          ...prior,
          position: { ...position, origin: { ...origin, ...patch } },
        })
      ),
    ].map((review) => query("返回仓位图", { ...detail, review }))
  );
  for (const reply of replies) {
    assert.ok(reply.text.includes("重新查询"), reply.text);
    assert.equal(reply.positionChart, undefined);
    assert.equal(reply.review, undefined);
  }
});

test("paging and choosing a position retain ordinals, reject stale revisions and restore the original page", async () => {
  const snapshots = structuredClone(pair);
  const row = snapshots[0]?.accounts[0];
  assert.ok(row);
  for (let i = 0; i < 5; i += 1) {
    row.holdings.push({ ...stable, name: `样本${i}`, symbol: `60011${i}` });
  }
  const query = (q: string, prior?: ChatResponse) =>
    ask(q, prior, { snapshots });
  const first = await query("打开12月1日到12月4日的仓位图");
  assert.equal(first.positionChart?.count, 7, first.text);
  assert.equal((await query("上一页", first)).positionChart, undefined);
  const page = await query("下一页", first);
  assert.deepEqual(
    page.positionChart?.items.map((r) => r.ref),
    ["P6", "P7"]
  );
  assert.deepEqual(
    (await query("上一页", page)).positionChart,
    first.positionChart
  );
  const detail = await query("P7", page);
  assert.equal(detail.positionChart?.items[0]?.symbol, "600114");
  const restored = await query("返回仓位变化图", detail);
  assert.deepEqual(restored.positionChart, page.positionChart);
  assert.equal((await query("P1", restored)).positionChart, undefined);
  const updated = { ...december, revision: randomUUID() };
  const stale = await ask("返回仓位图", detail, {
    snapshots,
    anchor: updated,
    months: [november, updated],
  });
  assert.ok(
    !(stale.positionChart || stale.review) && stale.text.includes("已更新"),
    stale.text
  );
  const [current] = snapshots;
  assert.ok(current);
  current.importedAt = "2026-12-05T10:00:00.000Z";
  assert.ok((await query("返回仓位图", detail)).text.includes("快照已更新"));
});

test("a position chart stays bound to its period, page, target and verified endpoint evidence", async () => {
  const all = await ask(question);
  const detail = await ask("P1", all);
  const t = detail.positionChart;
  const first = t?.items[0];
  assert.ok(t && first?.data?.opening && all.positionChart);
  for (const invalid of [
    { ...detail, review: all.review },
    { ...detail, review: undefined },
    { ...detail, draftId: randomUUID() },
    {
      ...all,
      positionChart: {
        ...all.positionChart,
        items: [...all.positionChart.items].reverse(),
      },
    },
    ...[
      { snapshotAt: null },
      { canReturn: false },
      { count: 2 },
      { offset: 5 },
    ].map((p) => ({ ...detail, positionChart: { ...t, ...p } })),
    ...[
      { account: 2 },
      { symbol: "OTHER" },
      { start: "2026-12-02" },
      { issue: "conflict" },
      { data: { ...first.data, reconciled: false } },
      {
        data: {
          ...first.data,
          opening: { ...first.data.opening, accountCurrency: null },
        },
      },
      { data: { ...first.data, steps: [...first.data.steps].reverse() } },
    ].map((p) => ({
      ...detail,
      positionChart: { ...t, items: [{ ...first, ...p }] },
    })),
  ]) {
    assert.equal(chatResponseSchema.safeParse(invalid).success, false);
  }
});
