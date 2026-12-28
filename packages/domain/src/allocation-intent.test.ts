import assert from "node:assert/strict";
import test from "node:test";
import { isAllocationScenarioRequest } from "./allocation-intent.js";

test("hypothetical allocations including mixed commands stay local", () => {
  for (const question of [
    "假设把中芯国际降到10%",
    "调仓试算",
    "试算 Ｈ７ 调至 １０％",
    "H1加仓到30%",
    "把它的仓位降低至5%",
    "再调至12.5%",
    "那 13.75% 呢？",
    "那 13.75% 会怎样？",
    "那 13.75% 需要多少资金",
    "试算 H1 剩余市值 10000 元",
    "我想试算中芯国际仓位",
    "模拟中芯国际10%仓位",
    "假设中芯国际仓位为10%",
    "假设把国证高股息率ETF降到10%",
    "每周跟踪中芯国际毛利率同时假设把持仓降到10%",
    "每周跟踪中芯国际，假设我的持仓目标10%",
    "每周跟踪中芯国际，试算 H1",
    "每周跟踪中芯国际毛利率，假设把中芯国际降到10%",
    "把H1和H2调到20%并下单",
    "把H1提高到20%",
    "账户1把S1调至10%",
    "我想把仓位降到一成",
  ]) {
    assert.ok(isAllocationScenarioRequest(question), question);
  }
  for (const question of [
    "中芯国际毛利率是否降到10%",
    "如果中芯国际毛利率降到10%会怎样？",
    "持仓公司的毛利率降到10%了吗",
    "这家公司负债率降至20%了吗",
    "H1 的占比",
    "它的财报",
    "查下我这月减仓了多少",
    "试算赎回费 #1-1。人民币场外基金，0天起1.5%。",
    "今天我持有的股票市值占比是多少？",
    "把中芯国际的跟踪频率改为每周",
    "账户1持仓分布",
  ]) {
    assert.ok(!isAllocationScenarioRequest(question), question);
  }
});
