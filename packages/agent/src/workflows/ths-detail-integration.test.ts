import assert from "node:assert/strict";
import test from "node:test";
import {
  type ChatResponse,
  chatResponseSchema,
  type StoredThsMonth,
  type ThsHistoryAccount,
  thsMonthSchema,
} from "@milo/contracts";
import { reviewThsMonth } from "./ths-review.js";

// Deliberately not in display order. The two sales on the 19th have no
// transaction time, and a second account interleaves the rows across pages.
const stock: ThsHistoryAccount = {
  kind: "stock",
  externalId: "manual_id:private-stock",
  name: "private-name",
  currency: "CNY",
  sourceAsOf: null,
  transactions: ["02", "19", "08", "19", "05", "11", "07"].map((day, i) => ({
    date: `2026-03-${day}`,
    operation: day === "19" ? "卖出" : "买入",
    symbol: i === 3 ? "000002" : "000001",
    name: i === 3 ? "海岸科技" : "青山工业",
    amount: day === "19" ? "1100" : "-1000",
    quantity: "100",
    price: day === "19" ? "11" : "10",
    fee: String(i + 1),
    cost: "88888",
    note: `当时判断${i + 1}`,
  })),
  cleared: [],
  cash: null,
  daily: [],
  profit: "58",
};
const fund: ThsHistoryAccount = {
  ...stock,
  kind: "fund",
  externalId: "fund:private-fund",
  currency: null,
  profit: "-13",
  cleared: null,
  transactions: ["20", "01"].map((day) => ({
    date: `2026-03-${day}`,
    operation: "申购",
    symbol: "159900",
    name: "山海基金",
    amount: "301",
    quantity: "100",
    price: null,
    fee: null,
    cost: null,
    note: null,
  })),
};
const data: StoredThsMonth = {
  ...thsMonthSchema.parse({
    month: "2026-03",
    through: "2026-03-20",
    accounts: [stock, fund],
  }),
  revision: "83efe178-f585-451e-9c9b-c57a5743d155",
  importedAt: "2026-03-20T08:00:00.000Z",
};
const hidden = /private-|88888/u;
const visible = /#[1-9]\d*-[1-9]\d*/gu;
function ask(text: string, prior?: ChatResponse, source = data) {
  const result = reviewThsMonth(
    source,
    text,
    prior?.review?.kind === "ths" ? prior.review : undefined,
    "2026-03-20"
  );
  const response = chatResponseSchema.parse(result);
  assert.doesNotMatch(response.text, hidden);
  assert.ok(response.text.includes("2026-03-01 至 2026-03-20"), text);
  return response;
}
function scope(answer: ChatResponse) {
  assert.ok(answer.review?.kind === "ths", answer.text);
  return answer.review;
}
function expectChoices(answer: ChatResponse, ids: string[]) {
  assert.deepEqual(scope(answer).choices, ids);
  assert.deepEqual(answer.text.match(visible), ids);
  assert.ok(!answer.text.includes("当时判断"));
}

function expectNoDetail(answer: ChatResponse) {
  assert.ok(!answer.text.includes("当时判断"), answer.text);
  if (answer.review?.kind === "ths") {
    assert.equal(answer.review.entry, undefined, answer.text);
  }
}

test("the current page exposes only its own per-account references and preserves raw row numbers", () => {
  const first = ask("交易流水");
  expectChoices(first, ["#2-1", "#1-2", "#1-4", "#1-6", "#1-3", "#1-7"]);
  const second = ask("下一页", first);
  expectChoices(second, ["#1-5", "#1-1", "#2-2"]);
  assert.equal(scope(ask("本页第一笔", second)).entry, 5);
  assert.equal(scope(ask("列表第二笔", second)).entry, 1);
  expectNoDetail(ask("本页第4笔", second));
  const detail = ask("查看#1-5", second);
  assert.equal(scope(detail).entry, 5);
  assert.ok(detail.text.includes("当时判断5"));
  for (const query of ["#1-2", "#9-1", "#1-500", "查看#1-1和#1-5"]) {
    expectNoDetail(ask(query, second));
  }
  expectNoDetail(ask("#1-5"));
  expectNoDetail(ask("那笔费用多少", first));
});

test("same-day ambiguity requires a choice, then short follow-ups remain on that exact sale", () => {
  const options = ask("最近一笔卖出");
  expectChoices(options, ["#1-2", "#1-4"]);
  assert.ok(options.text.includes("无法判断同日先后"));
  assert.ok(ask("下一页", options).text.includes("候选编号"));
  assert.equal(scope(ask("列表第二笔", options)).entry, 4);
  const sale = ask("#1-4", options);
  const selected = scope(sale);
  assert.equal(selected.account, 1);
  assert.equal(selected.entry, 4);
  assert.equal(selected.symbol, "000002");
  for (const question of ["那笔费用多少", "当时的备注", "这笔赚了多少"]) {
    const answer = ask(question, sale);
    assert.equal(scope(answer).entry, 4);
    assert.ok(answer.text.includes("费用 4"));
    assert.ok(answer.text.includes("当时判断4"));
    assert.ok(answer.text.includes("无法核实持仓成本和已实现盈亏"));
  }
});

test("account, instrument and asset filters constrain lists and individual matches", () => {
  const selected = ask("只看第一个账户的海岸科技交易流水");
  expectChoices(selected, ["#1-4"]);
  assert.equal(scope(ask("#1-4", selected)).entry, 4);
  assert.equal(scope(ask("账户1的000001最近一笔卖出")).entry, 2);
  assert.equal(scope(ask("账户2的最近一笔申购")).account, 2);
  for (const question of [
    "账户2的海岸科技最近一笔卖出",
    "未知证券最近一笔卖出",
    "上个月最近一笔卖出",
  ]) {
    const answer = ask(question);
    expectNoDetail(answer);
    assert.ok(
      answer.review?.kind !== "ths" || !answer.review.choices?.length,
      question
    );
  }
  const stocks = ask("股票账户的交易流水");
  assert.equal(scope(stocks).asset, "stock");
  expectChoices(stocks, ["#1-2", "#1-4", "#1-6", "#1-3", "#1-7", "#1-5"]);
  const funds = ask("基金账户的交易流水");
  assert.equal(scope(funds).asset, "fund");
  expectChoices(funds, ["#2-1", "#2-2"]);
  const purchase = ask("#2-1", funds);
  assert.ok(purchase.text.includes("币种未知"));
  assert.ok(purchase.text.includes("费用 未提供"));
});

test("account selection can disambiguate a full name but cannot shorten it to another security", () => {
  const source = (name: string) => ({
    ...data,
    accounts: [
      {
        ...stock,
        transactions: stock.transactions.map((row) => ({
          ...row,
          name,
          symbol: "000001",
        })),
      },
      fund,
    ],
  });
  const query = "账户1的山海基金交易流水";
  const short = ask(query, undefined, source("山海"));
  assert.equal(short.timeline, undefined);
  assert.ok(short.text.includes("证券全名或完整代码"));
  const duplicate = source("山海基金");
  assert.equal(
    ask("山海基金交易流水", undefined, duplicate).timeline,
    undefined
  );
  const exact = ask(query, undefined, duplicate);
  assert.equal(scope(exact).account, 1);
  assert.equal(scope(exact).symbol, "000001");
  assert.equal(exact.timeline?.count, 7);
});

test("a new trade ranking can explicitly reset the account filter but cannot ignore conflicts", () => {
  const selected = ask("账户1的海岸科技交易流水");
  for (const q of ["全部账户最近一笔的手续费", "所有账户的第一笔备注"]) {
    const detail = ask(q, selected);
    assert.equal(scope(detail).account, 2);
    assert.equal(scope(detail).entry, 1);
    assert.ok(detail.text.includes("费用 未提供"));
  }
  for (const q of [
    "基金账户1的第一笔的手续费",
    "全部账户和账户1的第一笔备注",
    "每个账户的第一笔手续费",
    "未知证券的第一笔手续费",
    "股票基金第一笔的备注",
    "第一笔和第二笔的手续费",
  ]) {
    expectNoDetail(ask(q, selected));
  }
});

test("a later revision invalidates prior choices and a fresh question resets the selected trade", () => {
  const list = ask("交易流水");
  const sale = ask("#1-2", list);
  assert.equal(scope(sale).entry, 2);
  const replacement = {
    ...data,
    revision: "f94a227c-909a-4753-beb1-1ea0a4507d4f",
  };
  for (const stale of [
    ask("#1-2", list, replacement),
    ask("本页的第一笔手续费", sale, replacement),
    ask("那笔费用多少", sale, replacement),
  ]) {
    assert.ok(stale.text.includes("已更新"));
    assert.equal(stale.review, undefined);
    assert.ok(!stale.text.includes("当时判断"));
  }
  for (const [question, view] of [
    ["各账户盈亏", "summary"],
    ["每日盈亏", "calendar"],
    ["资金变动", "cash"],
    ["清仓记录", "cleared"],
    ["交易流水", "trades"],
  ] as const) {
    const answer = ask(question, sale);
    assert.equal(scope(answer).view, view, question);
    assert.equal(scope(answer).entry, undefined);
    assert.equal(scope(answer).symbol, undefined);
    assert.equal(scope(answer).account, undefined);
    assert.ok(!answer.text.includes("当时判断"));
    expectNoDetail(ask("那笔费用多少", answer));
  }
});
