import assert from "node:assert/strict";
import test from "node:test";
import {
  type ChatResponse,
  chatResponseSchema,
  type StoredThsMonth,
  type ThsHistoryAccount,
} from "@milo/contracts";
import { reviewThsMonth } from "./ths-review.js";

const privateFields = /private|11\.125/u;
const firstAccount = /账户 1.*CNY.*盈亏 13\.21/u;
const secondAccount = /账户 2.*币种未知.*盈亏 未提供/u;
const stockFacts = /账户 1|13\.21|CNY/u;
const cashFacts =
  /期初资产 80.*期末资产 101.*转入 20.*转出 2.*分红 未提供.*盈亏 3/u;
const days = /03-05.*盈亏 未提供.*\n.*03-03.*盈亏 -6/u;
const missingDays = /账户 2|03-04/u;
const fundRecord = /03-09.*申购.*天弘基金.*费用 未提供/u;
const pageCount = /共 7 条.*下一页/u;
const closedTrade = /建仓日 2025-12-20.*盈亏 18/u;
const hiddenAmounts = /13\.21|-2225/u;
const unsafeLabels = /\[点这里\]|<br>|\n#/u;

const fill = {
  date: "2026-03-03",
  operation: "买入",
  symbol: "000001",
  name: "平安银行",
  quantity: "200",
  price: "11.10",
  amount: "-2225.00",
  fee: "5",
  cost: "11.125",
  note: "private-note",
};
const stock: ThsHistoryAccount = {
  externalId: "private-id",
  name: "private-account",
  kind: "stock",
  currency: "CNY",
  sourceAsOf: null,
  transactions: Array.from({ length: 7 }, () => fill),
  profit: "13.21",
  daily: [
    {
      date: fill.date,
      profit: "-6",
      asset: "99",
      netAsset: "87",
      netValue: "1.04",
    },
    {
      date: "2026-03-05",
      profit: null,
      asset: null,
      netAsset: null,
      netValue: null,
    },
  ],
  cash: {
    startAsset: "80",
    endAsset: "101",
    moneyIn: "20",
    moneyOut: "2",
    bonus: null,
    profit: "3",
  },
  cleared: [
    {
      name: fill.name,
      symbol: fill.symbol,
      openDate: "2025-12-20",
      closeDate: "2026-03-10",
      profit: "18",
      buyPrice: "10",
      sellPrice: "11",
      fee: "2",
    },
  ],
};
const fund: ThsHistoryAccount = {
  ...stock,
  kind: "fund",
  externalId: "private-other",
  currency: null,
  profit: null,
  daily: [],
  cash: null,
  cleared: null,
  transactions: [
    {
      ...fill,
      name: "天弘基金",
      symbol: "000002",
      operation: "申购",
      price: null,
      fee: null,
      amount: "20",
      date: "2026-03-09",
    },
  ],
};
const data: StoredThsMonth = {
  month: "2026-03",
  through: "2026-03-20",
  importedAt: "2026-03-20T08:00:00.000Z",
  revision: "04aeecf3-99ac-4da0-a737-a499bbe2fd58",
  accounts: [stock, fund],
};
function ask(q: string, prior?: ChatResponse, current = data) {
  const response = reviewThsMonth(
    current,
    q,
    prior?.review?.kind === "ths" ? prior.review : undefined,
    "2026-03-22"
  );
  chatResponseSchema.parse(response);
  assert.doesNotMatch(response.text, privateFields);
  assert.ok(
    response.text.includes("同花顺投资账本 · 2026-03-01 至 2026-03-20")
  );
  return response;
}

test("month summary, cash and sparse daily results keep distinct account scopes and units", () => {
  const summary = ask("这个月各账户盈亏");
  assert.match(summary.text, firstAccount);
  assert.match(summary.text, secondAccount);
  const second = ask("只看第二个账户呢", summary);
  assert.doesNotMatch(second.text, stockFacts);
  assert.ok(ask("资金变动呢", second).text.includes("未提供资金变动汇总"));
  const cash = ask("本月资金变动", second);
  assert.match(cash.text, cashFacts);
  const daily = ask("账户1的每日盈亏");
  assert.match(daily.text, days);
  assert.doesNotMatch(daily.text, missingDays);
});

test("an out-of-month fund quote is excluded and account time stays distinct from sync time", () => {
  const stale: ThsHistoryAccount = {
    ...fund,
    transactions: [],
    profitUnavailable: "outside-period",
    sourceAsOf: "2026-02-28 15:00:00",
  };
  for (const q of ["账户盈亏", "每日盈亏"]) {
    const answer = ask(q, undefined, { ...data, accounts: [stale] });
    assert.ok(answer.text.includes("基金净值日期超出所选月份，未采用该盈亏"));
    assert.ok(!answer.text.includes("盈亏 0"));
    assert.ok(answer.text.includes("账本时点 2026-02-28 15:00:00"));
    assert.ok(answer.text.includes("本机同步"));
    assert.ok(answer.text.includes("查询范围"));
  }
});

test("paging preserves identical fills, account and instrument, and avoids stale references", () => {
  const trades = ask("列出交易流水");
  assert.match(trades.text, fundRecord);
  const first = ask("只看第一个账户的平安银行", trades);
  assert.equal(first.text.split("金额 -2225.00").length - 1, 6);
  assert.match(first.text, pageCount);
  const second = ask("下一页", first);
  assert.ok(second.text.includes("第 7–7 条"));
  assert.ok(!second.text.includes("天弘基金"));
  assert.ok(ask("下一页", second).text.includes("最后一页"));
  const changed = ask("下一页", first, {
    ...data,
    revision: "386ee154-73f1-4b75-8545-4ba8194a604a",
  });
  assert.ok(changed.text.includes("已更新"));
  assert.equal(changed.review, undefined);
  assert.match(ask("清仓记录呢", first).text, closedTrade);
  assert.ok(ask("只看000001的清仓记录").text.includes("整段持有期"));
  assert.ok(ask("天弘基金的交易流水").text.includes("确认日"));
});

test("unknown or ambiguous scopes never fall back to the entire month", () => {
  for (const q of [
    "上个月交易流水",
    "今年盈亏",
    "过去7天盈亏",
    "3月10日的盈亏",
    "2026-02资金变动",
    "上月的下一页",
  ]) {
    assert.ok(ask(q).text.includes("切换月份"), q);
  }
  for (const q of [
    "这只的交易流水",
    "这个账户的清仓记录",
    "只看未知证券的交易",
    "只看123456",
    "账户1和2的交易",
    "只看第3个账户",
    "账户2的平安银行流水",
    "平安银行赚多少",
    "平安银行收益归因",
    "交易成本",
    "两个账户的收益率",
  ]) {
    const received = ask(q);
    assert.equal(received.review, undefined, q);
    assert.doesNotMatch(received.text, hiddenAmounts);
  }
  const same = { ...fund, transactions: [{ ...fill, name: "同码基金" }] };
  assert.ok(
    ask("000001交易", undefined, {
      ...data,
      accounts: [stock, same],
    }).text.includes("相同代码")
  );
});

test("provider names and operation labels cannot create Markdown links or new lines", () => {
  const unsafe = {
    ...fill,
    name: "\n`[点这里](https://example.org)\n",
    operation: "<br>\n# test",
  };
  const reply = ask("交易流水", undefined, {
    ...data,
    accounts: [{ ...stock, transactions: [unsafe] }],
  });
  assert.doesNotMatch(reply.text, unsafeLabels);
});
