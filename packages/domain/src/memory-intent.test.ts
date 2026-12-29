import assert from "node:assert/strict";
import test from "node:test";
import {
  isPersonalMemoryRequest,
  isTradeHabitRequest,
} from "./memory-intent.js";

test("trading habits and rule checks need a local month even with overlapping memory terms", () => {
  for (const question of [
    "操作习惯",
    "我的交易习惯怎么样？",
    "交易频率",
    "我最近是不是频繁交易",
    "反复交易",
    "我买卖太频繁了吗？",
    "同日双向",
    "有没有同一天又买又卖",
    "哪些操作偏离了我的投资原则",
    "哪些交易违反了原则",
    "看一下原则偏差",
    "查看投资原则偏差",
    "我的操作符合投资原则吗",
    "按我的投资原则复盘交易",
    "我有没有遵守每天交易不超过3笔的原则",
    "按每月交易不超过10笔复盘",
    "核对同一证券同日不双向交易",
    "我哪一天交易最多",
    "是否遵守同一证券同日不双向交易？",
    "G1",
    "查看 g2",
    "E1 费用",
    "Ｅ ３ 这笔的备注",
    "Trading habits",
    "Was I overtrading?",
    "How often did I trade?",
    "Did I violate my investment rules?",
  ]) {
    assert.equal(isTradeHabitRequest(question), true, question);
    assert.equal(isPersonalMemoryRequest(question), false, question);
  }
});

test("trade limits and explicit memory edits take precedence over habit reviews", () => {
  for (const text of [
    "每天交易不超过3笔",
    "每日交易不超过３笔",
    "每个交易日最多交易三次",
    "每日交易笔数上限为3笔",
    "每天不超过3笔交易",
    "单日 交易 ≤ ３ 笔",
    "每月交易不超过10笔",
    "每个月交易不超过１０笔。",
    "每个月交易次数限制在十次",
    "同一证券同日不双向交易",
    "同一只股票当天不得双向买卖",
    "不要在同一天又买又卖",
    "记住我的交易习惯",
    "请记下避免频繁买卖",
    "添加一条原则：避免频繁交易",
    "把第1条原则改成避免反复交易",
    "Ｍ ２改为同日双向交易要谨慎",
    "Remember my trading habits",
    "Delete my trading rules about overtrading",
  ]) {
    assert.equal(isTradeHabitRequest(text), false, text);
    assert.equal(isPersonalMemoryRequest(text), true, text);
  }
});

test("ordinary records, attribution and filings do not become habit reviews", () => {
  for (const text of [
    "收益归因",
    "我的交易流水",
    "每月交易明细",
    "同一天的买卖流水",
    "交易次数",
    "我的盈利和亏损分别来自哪里",
    "是否符合我的持仓上限",
    "按投资原则核对财报",
    "按我的投资原则核对财报中的关联交易",
    "每周跟踪英伟达，按我的投资原则",
    "哪些持仓符合我的投资原则",
    "G1A、ME1、AE12 和 E1B 的持仓",
    "交易所交易型基金",
  ]) {
    assert.equal(isTradeHabitRequest(text), false, text);
  }
});

test("questions about personal memory and preferences route locally", () => {
  for (const question of [
    "我的记忆",
    "个人记忆",
    "你记得我什么",
    "你记住了什么",
    "你还记得关于我的哪些信息？",
    "记住，以后先看经营现金流",
    "我有哪些投资原则",
    "我的研究标准",
    "按我的选股标准看看我的组合",
    "我的偏好呢？",
    "投资偏好是什么",
    "清除投资期限",
    "个人记忆中的期限",
    "我 的 投 资 期 限",
    "我更偏好低负债公司",
    "我的风险承受能力",
    "保存我的投资周期为五年",
    "我的持仓上限",
    "单只持仓占比不超过20%",
    "单项持仓占比不超过20%",
    "单项持仓不超过20%",
    "记住单只持仓占比不超过20%",
    "单只股票的仓位上限是 １５％",
    "单只股票持仓占比 ≤ ２０％",
  ]) {
    assert.equal(isPersonalMemoryRequest(question), true, question);
  }
});

test("memory edits, numbered references and English commands stay local", () => {
  for (const question of [
    "忘记第1条原则",
    "清空第二条原则",
    "删除第２条原则",
    "纠正第2条原则",
    "把第2条原则改为不追涨",
    "忘记上一条",
    "M1 改成看估值",
    "请删除 Ｍ ２",
    "m3",
    "What do you remember about me?",
    "What do you know about me?",
    "Remember that I prefer dividend stocks.",
    "Show my investment principles",
    "What is my investment horizon?",
    "Forget the second rule",
    "Delete all my memories",
    "Update my research criteria",
    "What are my criteria?",
    "My position size limit is 10%",
  ]) {
    assert.equal(isPersonalMemoryRequest(question), true, question);
  }
});

test("ordinary holdings, filings and transaction questions retain their own routes", () => {
  for (const question of [
    "",
    "今天我的持仓有哪些？",
    "我的持仓占比最高的是哪只？",
    "哪些单只持仓占比不超过20%？",
    "现在我持有多少记忆芯片股票？",
    "看看 M1A、XM1 和 IBM1 的仓位",
    "我的持仓财报",
    "这家公司的投资理由",
    "记下中芯国际的投资理由：关注产能",
    "我的持有理由",
    "H1 的财报",
    "F1 的跟踪情况",
    "我的投资判断和委托",
    "我记得上周买入了这只股票",
    "忘记了交易日期，查上笔卖出",
    "纠正第2条交易记录",
    "交易时间线",
    "清仓记录",
    "What is my investment thesis?",
    "I remember buying this stock last week",
    "What are my current position weights?",
  ]) {
    assert.equal(isPersonalMemoryRequest(question), false, question);
  }
});

test("new personal preferences stay local without intercepting target allocations", () => {
  for (const command of [
    "我的风险偏好",
    "我的投资目标",
    "单个账户的最大回撤不高于8%",
    "每个账户最大回撤不得超过10%",
    "我的长期目标",
    "my risk tolerance",
    "investment goals",
  ]) {
    assert.equal(isPersonalMemoryRequest(command), true, command);
  }
  for (const query of [
    "试算我的目标仓位10%",
    "我的目标持仓占比",
    "按我的目标权重调仓",
  ]) {
    assert.equal(isPersonalMemoryRequest(query), false, query);
  }
});

test("inferred trading style uses transactions, explicit self-descriptions stay in the memory editor", () => {
  for (const question of [
    "我的投资风格",
    "记住我的交易风格是长线",
    "删除我的投资风格",
    "我偏好投资风格稳健的基金",
    "我的交易风格改为谨慎",
  ]) {
    assert.ok(isPersonalMemoryRequest(question), question);
    assert.ok(!isTradeHabitRequest(question));
  }
  for (const question of [
    "交易风格",
    "根据我过去一年的交易，分析一下我的投资风格",
    "分析我的投资风格",
    "基于真实操作判断个人投资风格",
    "复盘我的历史决策",
    "Analyze my investment style over the past year",
  ]) {
    assert.ok(isTradeHabitRequest(question), question);
    assert.ok(!isPersonalMemoryRequest(question));
  }
});
