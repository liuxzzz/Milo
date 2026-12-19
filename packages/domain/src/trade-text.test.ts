import assert from "node:assert/strict";
import test from "node:test";
import { parseTradeCsv, tradeCsvHeader } from "@milo/contracts";
import { formatSingleTrade, formatTradeReport } from "./trade-text.js";
import { replayTrades } from "./trades.js";

function replay(...lines: string[]) {
  return replayTrades(
    parseTradeCsv([tradeCsvHeader.join(","), ...lines].join("\n"))
  );
}

const month = { start: "2026-02-01", end: "2026-02-28" };
const fixture = replay(
  "b0,2026-01-01,甲,A,一号,CNY,买入,10,10,2,首笔买入",
  "v0,2026-01-31,甲,A,一号,CNY,估值,,11,,",
  "in,2026-02-01,甲,,,CNY,转入,,200,,",
  "out,2026-02-01,甲,,,CNY,转出,,50,,",
  "b1,2026-02-01,乙,B,二号,CNY,买入,3,20,0,跟踪",
  "b2,2026-02-01,乙,C,三号,USD,买入,1,5,1,",
  "s1,2026-02-05,甲,A,一号,CNY,卖出,5,15,1,兑现",
  "d1,2026-02-05,甲,A,一号,CNY,分红,,8,1,",
  "s2,2026-02-07,乙,B,二号,CNY,卖出,3,15,0,调整",
  "s3,2026-02-09,乙,C,三号,USD,卖出,1,13,0,",
  "v1,2026-02-28,甲,A,一号,CNY,估值,,16,0,",
  "v2,2026-03-01,乙,A,一号,CNY,估值,,100,0,",
  "v3,2026-03-02,甲,A,一号,USD,估值,,100,0,"
);

test("moving cost, transfer exclusion, net dividends, period valuation and currency totals reconcile", () => {
  const text = formatTradeReport(fixture, month, "summary");
  assert.ok(text.includes("转入 200，转出 50，净转入 +150"));
  assert.ok(text.includes("已实现 +8，净分红 +7，合计 +15。费用 2"));
  assert.ok(text.includes("浮盈变化 +21，期间总盈亏 **+36**"));
  assert.ok(text.includes("数量 10 → 5，浮盈 +8"));
  assert.ok(text.includes("期间总盈亏 **+7**"));
  assert.ok(text.includes("#v0") && text.includes("#v1"));
  assert.ok(text.indexOf("#s1") < text.indexOf("#s2"));
  assert.ok(!text.includes("#v2"));
  const one = formatTradeReport(
    fixture,
    { ...month, account: "甲", symbol: "A" },
    "summary"
  );
  assert.ok(one.includes("单个标的不分摊账户出入金"));
  assert.ok(one.includes("期间总盈亏 **+51**"));
  assert.ok(!one.includes("#s2"));
});

test("stale or absent valuation is not substituted and missing transfer records do not imply funding", () => {
  const text = formatTradeReport(
    fixture,
    { start: "2026-02-02", end: "2026-02-27", account: "甲" },
    "summary"
  );
  assert.ok(text.includes("缺 2026-02-01 收盘估值"));
  assert.ok(text.includes("缺 2026-02-27 收盘估值"));
  assert.ok(text.includes("无法核算期间总盈亏"));
  assert.ok(text.includes("期内无出入金记录"));
  assert.ok(!text.includes("期间总盈亏 **"));
  const noRows = formatTradeReport(
    fixture,
    { ...month, account: "丙" },
    "summary"
  );
  assert.ok(noRows.includes("没有匹配"));
});

test("calendar displays only realized gains and net dividends by day and currency", () => {
  const text = formatTradeReport(fixture, month, "calendar");
  assert.ok(text.includes("2026-02-05　+30（已实现 +23，净分红 +7）"));
  assert.ok(text.includes("2 天有卖出或分红，合计 +15"));
  assert.ok(text.includes("2026-02-09　+7"));
  assert.ok(!(text.includes("#in") || text.includes("#v1")));
});

test("behavior counts sales and traces best, worst and original notes", () => {
  const text = formatTradeReport(fixture, month, "behavior");
  assert.ok(text.includes("卖出盈利 1 笔，亏损 1 笔，持平 0 笔"));
  assert.ok(text.includes("盈利笔数占 50.00%"));
  assert.ok(text.includes("#s1") && text.includes("#s2"));
  assert.ok(
    text.includes("兑现") && text.includes("调整") && text.includes("跟踪")
  );
  assert.ok(!text.includes("首笔买入"));
});

test("single trade reconciles cost, quantity and a separate later mark from the same account and currency", () => {
  const sale = formatSingleTrade(fixture, "s1");
  assert.ok(sale.includes("现金 +74，已实现 +23"));
  assert.ok(sale.includes("持仓数量 10 → 5，持仓总成本 102 → 51"));
  assert.ok(sale.includes("移动加权法结转成本 51"));
  assert.ok(sale.includes("#v1") && sale.includes("相差 +6"));
  assert.ok(formatSingleTrade(fixture, "s2").includes("暂时无法进行持有对照"));
  assert.ok(formatSingleTrade(fixture, "b0").includes("相差 +58"));
  assert.ok(formatSingleTrade(fixture, "v1").includes("浮动盈亏 +29"));
  assert.ok(formatSingleTrade(fixture, "d1").includes("净分红 +7"));
  assert.ok(formatSingleTrade(fixture, "out").includes("不计入投资收益"));
  assert.ok(formatSingleTrade(fixture, "unknown").includes("没有找到"));
});

test("Markdown in account and notes remains literal, and long journals stop on a full row", () => {
  const large = replay(
    ...Array.from(
      { length: 250 },
      (_, i) =>
        `${i},2026-02-02,甲\`[链接](https://example.com),A,一号,CNY,买入,10,1,0,\`\`\`[备注](https://example.com)`
    )
  );
  const text = formatTradeReport(large, month, "trades");
  assert.ok(text.includes("`甲 [链接](https://example.com)`"));
  assert.ok(text.includes("备注 `[备注](https://example.com)`"));
  assert.ok(text.includes("仅展示部分明细"));
  assert.ok(text.length <= 12_000);
});

test("focused moving basis starts with the last build from flat and stops at the selected fill", () => {
  const history = replay(
    "old,2026-02-01,甲,A,一号,CNY,买入,5,1,,",
    "closed,2026-02-01,甲,A,一号,CNY,卖出,5,1,,",
    "new1,2026-02-02,甲,A,一号,CNY,买入,100,10,2,",
    "other,2026-02-02,乙,A,一号,CNY,买入,100,80,2,",
    "foreign,2026-02-02,甲,A,一号,USD,买入,100,80,2,",
    "partial,2026-02-02,甲,A,一号,CNY,卖出,50,15,2,",
    "new2,2026-02-02,甲,A,一号,CNY,买入,50,12,1,",
    "sale,2026-02-03,甲,A,一号,CNY,卖出,100,15,2,",
    "later,2026-02-03,甲,A,一号,CNY,买入,100,80,2,"
  );
  const cost = formatSingleTrade(history, "sale", "cost");
  for (const id of ["new1", "new2", "partial", "sale"]) {
    assert.ok(cost.includes(`#${id}`));
  }
  for (const id of ["old", "closed", "other", "foreign", "later"]) {
    assert.ok(!cost.includes(`#${id}`));
  }
  assert.ok(cost.includes("1102 ÷ 100 = 11.02"));
  assert.ok(cost.includes("100 × 15 − 费用 2 = 1498"));
  assert.ok(cost.includes("1498 − 1102 = +396"));
  assert.ok(cost.includes("结转成本 501"));
  const purchase = formatSingleTrade(history, "new2", "cost");
  assert.ok(purchase.includes("本次买入计入成本 **601 CNY**"));
  assert.ok(!purchase.includes("#sale"));
});

test("direct hold and note follow-ups stay on the selected trade without repeating the full review", () => {
  const hold = formatSingleTrade(fixture, "s1", "hold");
  assert.ok(hold.includes("差额为 **+6 CNY**"));
  assert.ok(hold.includes("2026-02-28") && hold.includes("#v1"));
  assert.ok(hold.includes("忽略后续交易"));
  assert.ok(!(hold.includes("持仓总成本") || hold.includes("兑现")));
  assert.ok(
    formatSingleTrade(fixture, "s2", "hold").includes("暂时无法进行持有对照")
  );
  const note = formatSingleTrade(fixture, "s1", "note");
  assert.ok(note.includes("兑现"));
  assert.ok(
    !(
      note.includes("首笔买入") ||
      note.includes("已实现") ||
      note.includes("差额")
    )
  );
  assert.ok(formatSingleTrade(fixture, "s3", "note").includes("没有填写备注"));
  assert.ok(formatSingleTrade(fixture, "in", "cost").includes("没有买卖成交"));
});
