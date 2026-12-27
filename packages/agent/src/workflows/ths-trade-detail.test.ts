import assert from "node:assert/strict";
import test from "node:test";
import {
  chatResponseSchema,
  type ReviewScope,
  type StoredThsMonth,
  type ThsHistoryAccount,
} from "@milo/contracts";
import { resolveTradeDetail } from "./ths-trade-detail.js";

type Scope = Extract<ReviewScope, { kind: "ths" }>;
const buy = {
  date: "2026-03-04",
  symbol: "000001",
  name: "测试股票",
  operation: "证券买入",
  quantity: "50",
  price: "20.50",
  amount: "-1027",
  fee: "2.00",
  cost: "20.5400",
  note: "按计划建仓",
};
const sale = {
  ...buy,
  date: "2026-03-12",
  operation: "卖出",
  price: "24",
  amount: "1197",
  fee: "3",
  cost: "9988",
  note: "达到目标价",
};
const stock: ThsHistoryAccount = {
  externalId: "manual_id:private-id",
  name: "private-name",
  currency: "CNY",
  kind: "stock",
  sourceAsOf: null,
  transactions: [
    buy,
    sale,
    {
      ...sale,
      date: "2026-03-05",
      symbol: "000003",
      name: "其他",
      amount: "991",
    },
  ],
  cleared: [],
  profit: "459",
  cash: null,
  daily: [],
};
const fund: ThsHistoryAccount = {
  ...stock,
  externalId: "fund:other-id",
  kind: "fund",
  currency: null,
  cleared: null,
  transactions: [
    {
      ...sale,
      date: "2026-03-19",
      operation: "赎回",
      symbol: "000002",
      name: "测试基金",
      amount: "336",
      fee: null,
      note: null,
    },
  ],
};
const data: StoredThsMonth = {
  month: "2026-03",
  through: "2026-03-20",
  revision: "04aeecf3-99ac-4da0-a737-a499bbe2fd58",
  importedAt: "2026-03-20T08:00:00Z",
  accounts: [stock, fund],
};
const list: Scope = {
  kind: "ths",
  month: data.month,
  revision: data.revision,
  view: "trades",
  choices: ["#2-1", "#1-2", "#1-3", "#1-1"],
};
const privateData =
  /private-|other-id|9988|20\.5400|459|sk-test|\n# heading|<img>|\[跳转\]/u;

function ask(
  question: string,
  prior?: Scope,
  selection: Pick<Scope, "account" | "symbol" | "asset"> = {},
  current = data
) {
  const answer = resolveTradeDetail(current, question, prior, selection);
  assert.ok(answer, question);
  chatResponseSchema.parse(answer);
  assert.doesNotMatch(answer.text, privateData);
  return answer;
}

test("raw per-account references and displayed positions both resolve to a stable transaction", () => {
  const detail = ask("查看#1-2", list);
  assert.deepEqual(detail.review, {
    kind: "ths",
    month: data.month,
    revision: data.revision,
    account: 1,
    entry: 2,
    choices: ["#1-2"],
    symbol: sale.symbol,
    view: "trades",
  });
  assert.ok(detail.text.includes("数量 50，单价 24，金额 1197，费用 3"));
  assert.deepEqual(ask("第2笔").review, detail.review);
  assert.deepEqual(ask("最近一笔卖出").review, detail.review);
  assert.ok(ask("第二笔卖出").text.includes("#1-3"));
  assert.ok(
    ask("最近一笔卖出", undefined, { symbol: "000003" }).text.includes("#1-3")
  );
  assert.ok(ask("最近一笔买入").text.includes("#1-1"));
  const first = ask("第1笔");
  assert.ok(first.text.includes("确认日 2026-03-19 · 币种未知"));
  assert.ok(first.text.includes("费用 未提供"));
  assert.ok(first.text.includes("备注　未提供"));
});

test("follow-up questions stay on the exact row and never infer cost basis or profit", () => {
  const { review } = ask("#1-2", list);
  assert.ok(review?.kind === "ths");
  for (const q of [
    "那笔费用多少",
    "这笔赚了多少",
    "当时的备注",
    "手续费呢？",
    "成本是多少",
  ]) {
    const detail = ask(q, review);
    assert.deepEqual(detail.review, review, q);
    assert.ok(detail.text.includes("达到目标价"));
    assert.ok(detail.text.includes("无法核实持仓成本和已实现盈亏"));
  }
  assert.equal(ask("那笔费用多少", review, { account: 2 }).review, undefined);
  const changed = ask("当时的备注", {
    ...review,
    revision: "b49bb336-909a-43c0-9bae-e0e1cb38cf43",
  });
  assert.equal(changed.review, undefined);
  assert.ok(changed.text.includes("已更新"));
  for (const question of [
    "本月盈亏",
    "哪些股票赚钱了",
    "收益归因",
    "各账户盈亏",
    "每日盈亏",
    "交易流水",
    "下一页",
    "每日收益",
    "清仓记录",
    "资金变动",
  ]) {
    assert.equal(resolveTradeDetail(data, question, review, {}), undefined);
  }
});

test("same-day executions have distinct identifiers but no inferred execution order", () => {
  const multiple = {
    ...data,
    accounts: [{ ...stock, transactions: [sale, sale] }],
  };
  for (const q of ["最近一笔卖出", "最早一笔", "第2笔"]) {
    const response = ask(q, undefined, {}, multiple);
    assert.ok(response.review?.kind === "ths");
    assert.deepEqual(response.review.choices, ["#1-1", "#1-2"]);
    const detail = ask("#1-2", response.review, {}, multiple);
    assert.ok(detail.review?.kind === "ths");
    assert.equal(detail.review.entry, 2);
    assert.ok(response.text.includes("无法判断同日先后"));
    assert.ok(response.text.includes("#1-1") && response.text.includes("#1-2"));
  }
  assert.equal(ask("#1-2", undefined, {}, multiple).review, undefined);
});

test("unknown labels, extra references and incompatible filters cannot broaden selection", () => {
  for (const question of [
    "#1-2和#1-1",
    "第2笔#1-2",
    "#3-2",
    "#1-2买入",
    "最近一笔未知证券卖出",
    "最近一笔000004卖出",
    "最近一笔买入卖出",
    "第0笔",
    "那笔费用多少",
  ]) {
    assert.equal(ask(question, list).review, undefined, question);
  }
  assert.equal(ask("#1-2", list, { account: 2 }).review, undefined);
  assert.equal(ask("#1-2", list, { asset: "fund" }).review, undefined);
  assert.equal(ask("#1-2", { ...list, choices: ["#2-1"] }).review, undefined);
  assert.equal(ask("#1-2", { ...list, view: "summary" }).review, undefined);
  assert.equal(ask("#1-2", { ...list, month: "2026-02" }).review, undefined);
  assert.ok(
    ask("最近一笔", undefined, { asset: "stock" }).text.includes("#1-2")
  );
  assert.equal(ask("#1-2", list, { symbol: "000003" }).review, undefined);
  assert.equal(
    ask("最近一笔卖出", undefined, { symbol: "000002" }).review,
    undefined
  );
});

test("notes cannot inject Markdown or disclose known account aliases and common credentials", () => {
  for (const note of [
    "private-name",
    "private-id",
    "other-id",
    "sk-test-token",
    "`[跳转](https://example.com)\n# heading <img>",
  ]) {
    const current = {
      ...data,
      accounts: [{ ...stock, transactions: [{ ...buy, note }] }, fund],
    };
    const answer = ask("#1-1", list, {}, current);
    assert.ok(answer.text.includes("备注"));
  }
});
