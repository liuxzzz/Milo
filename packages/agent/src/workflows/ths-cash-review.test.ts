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

const today = "2026-12-13";
const symbol = "001234";
const equity = { symbol, name: "青山制造" };
const id = "private-stock";
const purchase = {
  ...equity,
  date: "2026-10-15",
  operation: "买入",
  price: "10",
  quantity: "100",
  amount: "-1001",
  fee: "1",
  note: "按计划建仓",
  cost: null,
};
function stock(
  day: string,
  start: number,
  end: number,
  incoming: number,
  outgoing: number,
  pnl: number
): ThsHistoryAccount {
  const profit = String(pnl);
  const items = [{ ...equity, type: "stock", market: "SZ", profit }];
  return {
    externalId: id,
    kind: "stock",
    name: "private-stock-name",
    currency: "CNY",
    profit,
    transactions: day.startsWith("2026-10") ? [purchase] : [],
    cleared: [],
    cash: {
      startAsset: String(start),
      endAsset: String(end),
      moneyIn: String(incoming),
      moneyOut: String(outgoing),
      bonus: "15",
      profit,
    },
    attribution: { total: profit, items, days: [{ date: day, profit, items }] },
    daily: [
      { date: day, asset: String(end), netAsset: null, netValue: null, profit },
    ],
    sourceAsOf: `${day} 16:00:00`,
  };
}
function fund(day: string, start: number): ThsHistoryAccount {
  const base = stock(day, start, start + 120, 150, 50, 20);
  return {
    ...base,
    externalId: "private-fund",
    kind: "fund",
    currency: "USD",
    transactions: [],
    cleared: null,
    attribution: undefined,
  };
}
function month(through: string, accounts: ThsHistoryAccount[]): StoredThsMonth {
  return {
    ...thsMonthSchema.parse({ month: through.slice(0, 7), through, accounts }),
    revision: randomUUID(),
    importedAt: `${through}T09:00:00Z`,
  };
}
const oct = "2026-10-31";
const nov = "2026-11-30";
const first = stock(oct, 10_000, 14_210, 5000, 500, -300);
const second = stock(nov, 14_210, 16_605, 3000, 400, -200);
const october = month(oct, [fund(oct, 2000), first]);
const november = month(nov, [second, fund(nov, 2120)]);
const source = [october, november];
const never = () => assert.fail("unexpected model, holdings or CSV call");
const hidden = /private-|按计划建仓/u;
const range = "10月到11月净转入多少，实际赚了多少";
async function ask(
  question: string,
  prior?: ChatResponse,
  months = source,
  anchor = november
) {
  const request = chatRequestSchema.parse({
    historyMonth: anchor.month,
    local: true,
    review: prior?.review,
    messages: [{ role: "user", content: question }],
  });
  const response = chatResponseSchema.parse(
    await localReview(
      request,
      {
        history: async () => anchor,
        historyRange: async (a, b) =>
          months.filter((m) => a <= m.month && m.month <= b),
        snapshots: never,
        positionSnapshots: never,
        journal: never,
        plan: never,
      },
      new AbortController().signal,
      today
    )
  );
  if (response.review?.kind === "ths" && response.review.view === "cash") {
    assert.doesNotMatch(JSON.stringify(response), hidden);
    assert.ok(!JSON.stringify(response.review).includes("16605"));
  }
  return response;
}
function cash(r: ChatResponse) {
  assert.ok(
    r.review?.kind === "ths" && r.review.view === "cash" && r.review.period,
    r.text
  );
  return r.review;
}
function has(reply: ChatResponse, ...parts: string[]) {
  for (const part of parts) {
    assert.ok(reply.text.includes(part), `${part} in ${reply.text}`);
  }
}

test("cash breakdown separates deposits from losses and keeps the selected directory across months", async () => {
  const report = await ask(range);
  assert.deepEqual(cash(report).period?.versions, [
    october.revision,
    november.revision,
  ]);
  has(
    report,
    "2026-10-01 至 2026-11-30",
    "账户 1",
    "CNY",
    "资产变化 +6605.00",
    "净转入 +7100.00",
    "投资盈亏 -500.00",
    "未解释差额 +5.00",
    "分红 30.00",
    "账户 2",
    "USD",
    "净转入 +200.00",
    "投资盈亏 +40.00"
  );
  const focused = await ask("只看第一个账户", report);
  assert.equal(cash(focused).account, 1);
  assert.ok(!focused.text.includes("USD"));
  const byMonth = await ask("按月明细", focused);
  has(byMonth, "2026-10", "未解释差额 +10.00", "2026-11", "未解释差额 -5.00");
  const back = await ask("返回资产变动", byMonth);
  assert.equal(back.text, focused.text);
  const net = await ask("扣掉出入金，实际赚了多少？", back);
  has(net, "投资盈亏 -500.00", "未解释差额 +5.00");
  const previous = await ask("上个月呢", net);
  has(previous, "2026-11-01 至 2026-11-30", "投资盈亏 -200.00");
  assert.equal(cash(previous).account, 1);
  const other = await ask("只看基金账户", net);
  assert.equal(cash(other).asset, "fund");
  assert.ok(!other.text.includes("CNY"));
  has(await ask("全部账户", other), "CNY", "USD");
});

test("cash can drill into the same account and period, then reset to the month from the shortcut", async () => {
  const focused = await ask("账户1 10月到11月资产变化");
  assert.equal(cash(focused).account, 1);
  const attr = await ask("收益归因", focused);
  assert.ok(
    attr.review?.kind === "ths" && attr.review.view === "contribution",
    attr.text
  );
  assert.equal(attr.review.account, 1);
  assert.equal(attr.charts?.[0]?.items[0]?.amount, "-500");
  const restored = await ask("返回资产变动", attr);
  assert.equal(restored.text, focused.text);
  const trades = await ask("交易时间线", focused);
  assert.ok(
    trades.review?.kind === "ths" && trades.review.windowRows,
    trades.text
  );
  assert.equal(trades.review.account, 1);
  assert.deepEqual(trades.review.period, cash(focused).period);
  const detail = await ask("L1", trades);
  has(detail, "#2-1", "按计划建仓");
  const reset = await ask("所选月资产变动", detail);
  assert.equal(cash(reset).account, undefined);
  has(reset, "2026-11-01 至 2026-11-30", "净转入 +2600.00", "USD");
});
test("partial dates report only available daily evidence and never prorate monthly deposits", async () => {
  const data = month(nov, [
    {
      ...second,
      daily: [
        {
          netAsset: null,
          netValue: null,
          date: "2026-11-09",
          asset: "16000",
          profit: "9999",
        },
        {
          netAsset: null,
          netValue: null,
          date: "2026-11-10",
          asset: "15990",
          profit: "-10",
        },
        {
          netAsset: null,
          netValue: null,
          date: "2026-11-12",
          asset: "16040",
          profit: "10",
        },
      ],
    },
  ]);
  const reply = await ask(
    "11月10日到12日的出入金和资产变动",
    undefined,
    [data],
    data
  );
  assert.equal(cash(reply).period?.start, "2026-11-10");
  has(reply, "资产变化 +40.00", "2 天", "日盈亏", "0.00", "净转入");
  for (const leak of ["2600", "3000", "-200", "9999", "16605"]) {
    assert.ok(!reply.text.includes(leak), reply.text);
  }
});
test("changed or incomplete reports and ambiguous account filters never become a broader answer", async () => {
  const prior = await ask(range);
  const changed = [{ ...october, revision: randomUUID() }, november];
  const stale = await ask("净转入呢", prior, changed);
  has(stale, "已更新");
  assert.equal(stale.review, undefined);
  has(await ask(range, undefined, [november]), "缺少完整月报");
  const bad = await Promise.all(
    [
      "账户3的资产变化",
      "账户1和账户2的净转入",
      "未知证券净入金",
      "001234的出入金",
      "股票账户和基金账户的资金变动",
      "账户1的基金账户净转入",
      "10月和11月净转入",
      "明年资产变动",
      "10月到11月的资产变动和收益率",
    ].map((q) => ask(q, prior))
  );
  for (const reply of bad) {
    assert.ok(
      !(
        reply.text.includes("16605") ||
        reply.text.includes("2240") ||
        reply.text.includes("净转入 +")
      ),
      reply.text
    );
  }
});

test("recent complete months, single month cutoff, and transaction amount questions retain their own meanings", async () => {
  const recent = await ask("最近两个完整月的资金变动");
  const reason = await ask(
    "10 月到 11 月资产变多了，是因为转入吗？实际赚了多少？"
  );
  assert.equal(reason.text, recent.text);
  assert.deepEqual(cash(recent).period, cash(await ask(range)).period);
  const current = month(today, [stock(today, 16_605, 16_505, 0, 0, -100)]);
  const partial = await ask("本月的资产变化", undefined, [current], current);
  has(partial, "2026-12-01 至 2026-12-13", "净转入 0.00", "投资盈亏 -100.00");
  const list = await ask("交易时间线", recent);
  const row = await ask("L1 买入金额", list);
  has(row, "#2-1", "按计划建仓");
  const back = await ask("返回资产变动", row);
  assert.deepEqual(cash(back).period, cash(recent).period);
  assert.equal(cash(back).symbol, undefined);
  const trigger = await ask("按月明细", recent);
  assert.equal(cash(trigger).cashDetail, true);
  const timeline = await ask("交易时间线", trigger);
  assert.ok(timeline.review?.kind === "ths" && timeline.review.windowRows);
  assert.equal(timeline.review.cashDetail, undefined);
});

test("changing dates preserves the account identity and duplicate or short months are not aggregated", async () => {
  const extra = month(oct, [
    ...october.accounts,
    { ...first, externalId: "private-extra" },
  ]);
  const months = [extra, november];
  const focused = await ask("10月账户3资产变动", undefined, months);
  assert.equal(cash(focused).account, 3);
  has(await ask("11月呢", focused, months), "没有原账户");
  const different = await ask("11月全部账户", focused, months);
  has(different, "USD", "CNY");
  has(await ask(range, undefined, [october, october, november]), "重复月报");
  const early = month("2026-10-30", [
    stock("2026-10-30", 10_000, 14_210, 5000, 500, -300),
  ]);
  has(await ask(range, undefined, [early, november]), "缺少完整月报");
  const revision = { ...november, revision: randomUUID() };
  const reloaded = await ask("按月明细", focused, [extra, revision], revision);
  has(reloaded, "已更新");
  assert.equal(reloaded.review, undefined);
});

test("cash scope retains only local selectors and cannot serialize detail pages under other views", async () => {
  const report = await ask("按月查看10月到11月资产变动");
  const scope = cash(report);
  assert.equal(scope.cashDetail, true);
  for (const extra of [
    { period: undefined },
    { view: "trades" },
    { entry: 1 },
    { symbol: "001234" },
    { cashDetail: false },
    { cashProfit: "123" },
  ]) {
    assert.equal(
      chatResponseSchema.safeParse({
        ...report,
        review: { ...scope, ...extra },
      }).success,
      false
    );
  }
});

test("explain which months have residuals even when their sum vanishes", async () => {
  const balanced = stock(nov, 14_210, 16_600, 3000, 400, -200);
  const updated = month(nov, [balanced]);
  const months = [october, updated];
  const answer = await ask(
    "账户1最近两个完整月的资产变动",
    undefined,
    months,
    updated
  );
  has(answer, "未解释差额 0.00", "2026-10 +10.00", "2026-11 -10.00");
  assert.ok(!answer.text.includes("已对平"));
  const explanation = await ask(
    "差额是哪个月产生的？",
    answer,
    months,
    updated
  );
  assert.equal(cash(explanation).cashDetail, true);
  has(explanation, "未解释差额 +10.00", "未解释差额 -10.00");
  const trades = await ask(
    "10月到11月青山制造赚了多少",
    answer,
    months,
    updated
  );
  assert.ok(
    trades.review?.kind === "ths" && trades.review.view === "contribution",
    trades.text
  );
  assert.equal(trades.review.symbol, "001234");
});

function yearOfProfits() {
  let balance = 5000;
  return [0, -15, 5, 50, 5, 5, 5, 50, 5, -15, 5, 5].map((value, i) => {
    const date = new Date(Date.UTC(2025, i + 1, 0)).toISOString().slice(0, 10);
    const start = balance;
    const transfer = i === 1 ? 10_000 : 0;
    balance += transfer + value;
    const account = stock(date, start, balance, transfer, 0, value);
    const other = fund(date, 2000 + 120 * i);
    return month(date, i % 2 ? [account, other] : [other, account]);
  });
}

test("annual monthly profit leaders include every tie, independent of deposits and the current detail page", async () => {
  const months = yearOfProfits();
  const query = (q: string, prior?: ChatResponse) => ask(q, prior, months);
  const report = await query("去年账户1哪月赚得最多");
  const scope = cash(report);
  assert.equal(scope.account, 1);
  assert.equal(scope.period?.versions.length, 12);
  has(
    report,
    "盈利最多",
    "2025-04、2025-08",
    "+50.00",
    "亏损最多",
    "2025-02、2025-10",
    "-15.00"
  );
  assert.ok(!report.text.includes("USD"));
  const details = await query("按月明细", report);
  const page = await query("下一页", details);
  assert.equal(cash(page).offset, 1);
  const again = await query("哪个月亏损最大？", page);
  assert.equal(again.text, report.text);
  assert.equal(cash(again).cashDetail, undefined);
  assert.deepEqual(cash(again).period, scope.period);
  const contribution = await query("收益归因", again);
  const back = await query("哪一个月赚得最多", contribution);
  assert.equal(back.text, report.text);
  const changed = months.map((m, i) =>
    i === 6 ? { ...m, revision: randomUUID() } : m
  );
  const stale = await ask("哪月亏得最多", back, changed);
  has(stale, "已更新");
  assert.equal(stale.review, undefined);
  const other = await query("2025年度账户2哪个月亏得最多");
  has(other, "USD", "没有亏损月份", "2025-01、2025-02", "2025-11、2025-12");
});

test("monthly profit questions reject ambiguous periods, mixed topics and implicit security expansion", async () => {
  const months = yearOfProfits();
  const focused = await ask("去年账户1青山制造的收益", undefined, months);
  const invalid = await Promise.all([
    ask("哪个月赚得最多"),
    ask("去年哪个月亏得最多", focused, months),
    ask("去年账户1青山制造哪月赚得最多", undefined, months),
    ask("去年哪个月转入最多", undefined, months),
    ask("去年哪个月收益率最高", undefined, months),
    ask("去年账户1哪个月赚得最多，净转入最多", undefined, months),
    ask("10月15日到11月30日哪月盈利最多"),
    ask("11月哪个月赚得最多"),
    ask("10月和11月哪个月赚得最多"),
  ]);
  for (const r of invalid) {
    assert.ok(
      !(
        r.text.includes("盈利最多") ||
        r.text.includes("投资盈亏 +") ||
        r.charts
      ),
      r.text
    );
  }
  const absent = await ask("去年哪个月赚得最多", undefined, months.slice(1));
  has(absent, "缺少完整月报", "2025-01");
  const noAccount = await ask(
    "去年账户1哪月赚得最多",
    undefined,
    months.map((m, i) =>
      i === 0 ? { ...m, accounts: m.accounts.slice(0, 1) } : m
    )
  );
  has(noAccount, "2025-01", "没有该账户记录");
  assert.ok(!noAccount.text.includes("盈利最多"));
});

test("monthly leaders disclose a month-to-date cutoff and suppress unresolved profit differences", async () => {
  const current = month(today, [stock(today, 16_605, 16_505, 0, 0, -100)]);
  const report = await ask(
    "账户1最近三个月哪月亏得最多",
    undefined,
    [...source, current],
    current
  );
  has(
    report,
    "没有盈利月份",
    "亏损最多",
    "2026-10",
    "-300.00",
    "末月仅截至 2026-12-13",
    "未完全核对"
  );
  const months = yearOfProfits();
  const record = months[1]?.accounts[0]?.daily[0];
  assert.ok(record);
  record.profit = "100";
  const conflict = await ask("账户1去年哪个月赚得最多", undefined, months);
  has(conflict, "2025-02", "日盈亏小计 100.00", "无法比较");
  assert.ok(!conflict.text.includes("盈利最多"));
});
