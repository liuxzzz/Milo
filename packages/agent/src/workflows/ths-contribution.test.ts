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

const date = "2026-03-12";
const day = { date, profit: "15.25" };
const first = {
  name: "青山工业",
  symbol: "000101",
  market: "SZ",
  type: "stock",
  profit: "20.253",
};
const second = {
  ...first,
  name: "海岸科技",
  symbol: "000102",
  profit: "-5.003",
};
const firstBook: ThsHistoryAccount = {
  kind: "stock",
  name: "private-account",
  externalId: "fund_key:private",
  currency: "CNY",
  sourceAsOf: null,
  transactions: [
    {
      date,
      operation: "买入",
      symbol: first.symbol,
      name: first.name,
      price: "12",
      amount: "-1200",
      quantity: "100",
      cost: null,
      fee: null,
      note: "private-note",
    },
  ],
  profit: day.profit,
  cash: null,
  cleared: [],
  daily: [{ ...day, netAsset: null, netValue: null, asset: null }],
  attribution: {
    total: day.profit,
    days: [day],
    items: [
      first,
      second,
      { ...first, symbol: "000103", name: "航运", profit: "0" },
    ],
  },
};
const fundBook: ThsHistoryAccount = {
  ...firstBook,
  kind: "fund",
  currency: null,
  externalId: "cust_id:private",
  transactions: [],
  cleared: null,
  daily: [],
  profit: null,
  profitUnavailable: "outside-period",
  attribution: { total: null, days: [], items: [] },
};
function ask(
  text: string,
  prior?: ChatResponse,
  books = [firstBook, fundBook]
) {
  const data: StoredThsMonth = {
    ...thsMonthSchema.parse({
      month: "2026-03",
      through: date,
      accounts: books,
    }),
    revision: "4fa7ee19-01de-4e0e-8a86-f9a7381d30e2",
    importedAt: "2026-03-12T08:00:00.000Z",
  };
  const answer = reviewThsMonth(
    data,
    text,
    prior?.review?.kind === "ths" ? prior.review : undefined,
    date
  );
  assert.ok(!JSON.stringify(answer).includes("private"));
  assert.ok(answer.text.includes("同花顺投资账本 · 2026-03-01 至 2026-03-12"));
  return chatResponseSchema.parse(answer);
}
function amounts(response: ChatResponse) {
  return response.charts?.flatMap((c) => c.items.map((i) => i.amount));
}
test("include daily evidence, zeroes and both signs without inferring the currency of a stale fund", () => {
  for (const q of [
    "收益归因",
    "各个品种贡献",
    "盈亏贡献",
    "这个月到底赚了谁的钱，又在哪些股票上亏了钱？",
    "个股盈亏",
  ]) {
    const result = ask(q);
    assert.deepEqual(amounts(result), ["20.253", "-5.003", "0"], q);
    assert.ok(
      result.text.includes("15.25") &&
        result.text.includes("核对一致") &&
        result.text.includes("日历记录截至")
    );
    assert.ok(!result.text.includes("-1200"));
    assert.ok(
      result.text.includes("盈利 20.253") && result.text.includes("亏损 5.003")
    );
    assert.ok(!result.text.includes("航运"));
    assert.equal(result.charts?.[0]?.currency, "账户 1 · CNY");
  }
  const all = ask("本月收益归因");
  assert.ok(all.text.includes("账户 2（基金 · 币种未知）"));
  assert.ok(all.text.includes("基金净值日期超出所选月份"));
  assert.ok(!ask("只看第一个账户呢", all).text.includes("账户 2"));
});
test("direction, account, symbol and change of view carry just the right filters", () => {
  const gain = ask("哪些股票赚钱了");
  assert.deepEqual(amounts(gain), ["20.253"]);
  assert.ok(!gain.text.includes("海岸科技"));
  assert.ok(!gain.text.includes("账户 2"));
  const loss = ask("亏的呢", gain);
  assert.deepEqual(amounts(loss), ["-5.003"]);
  assert.deepEqual(amounts(ask("只看第一个账户呢", loss)), ["-5.003"]);
  assert.deepEqual(amounts(ask("股票账户里哪只亏得最多")), ["-5.003"]);
  assert.deepEqual(amounts(ask("海岸科技赚多少")), ["-5.003"]);
  const one = ask("只看青山工业", loss);
  assert.deepEqual(amounts(one), ["20.253"]);
  const list = ask("再看它的交易流水", one);
  assert.ok(list.text.includes("#1-1") && list.text.includes("-1200"));
  assert.equal(list.charts, undefined);
  assert.deepEqual(amounts(ask("这只证券的收益呢", list)), ["20.253"]);
  assert.deepEqual(amounts(ask("账户1的000102收益归因")), ["-5.003"]);
  assert.equal(ask("各账户盈亏", one).charts, undefined);
});
test("account difference is distinct from each contribution, with no reassignment of invalid values", () => {
  const items = [
    first,
    second,
    { ...first, symbol: "000106", name: "空值", profit: null },
  ];
  const book = {
    ...firstBook,
    currency: null,
    profit: "18.25",
    attribution: { total: "19", days: [], items },
  };
  const result = ask("收益归因", undefined, [book]);
  for (const word of [
    "未解释差额 3.00",
    "不分摊",
    "日历总额 19.00",
    "逐日记录缺失",
    "1 项缺少有效金额",
    "币种未知",
  ]) {
    assert.ok(result.text.includes(word), word);
  }
  assert.deepEqual(amounts(result), ["20.253", "-5.003"]);
  const missing = ask("空值的收益", undefined, [book]);
  assert.equal(missing.charts, undefined);
  assert.ok(missing.text.includes("不按零计算"));
  const old = ask("青山工业收益归因", undefined, [
    { ...firstBook, attribution: undefined },
  ]);
  assert.equal(old.review, undefined);
  assert.ok(old.text.includes("重新同步") && !old.text.includes("15.25"));
});
test("ambiguous market and unknown filters cannot produce an unscoped chart", () => {
  for (const q of [
    "2026-02收益归因",
    "上周哪些股票赚钱",
    "123456收益归因",
    "0001011收益",
    "未知证券盈亏贡献",
    "青山工业和海岸科技的贡献",
    "青山工业的收益率",
    "每日收益归因",
    "000101在第二个账户的收益",
    "哪个季度亏得最多",
    "上海收益归因",
  ]) {
    const result = ask(q);
    assert.equal(result.charts, undefined, q);
    assert.ok(!result.text.includes("15.25"), q);
  }
  const book = {
    ...firstBook,
    attribution: {
      total: null,
      days: [],
      items: [first, { ...first, market: "HK" }],
    },
  };
  const response = ask("000101盈亏", undefined, [book]);
  assert.ok(response.text.includes("多个市场"));
  assert.equal(response.charts, undefined);
  const full = ask("归因", undefined, [book]);
  assert.equal(full.charts?.[0]?.items.length, 2);
  assert.ok(full.text.includes("HK") && full.text.includes("SZ"));
});
test("large pages iterate all accounts with one chart per account and stable unrounded labels", () => {
  const books = Array.from({ length: 5 }, (_, i) => ({
    ...firstBook,
    externalId: `account-${i}`,
    attribution: {
      total: null,
      days: [],
      items: Array.from({ length: 8 }, (_row, j) => ({
        ...first,
        name: "[跳转](bad)\n<evil>",
        symbol: `S${i}${j}`,
        profit: String(j),
      })),
    },
  }));
  let page = ask("收益归因", undefined, books);
  const visited = new Set<string>();
  for (const count of [4, 1, 4, 1]) {
    assert.ok(!page.text.includes("[跳转]"));
    assert.equal(page.charts?.length, count);
    assert.equal(new Set(page.charts?.map((c) => c.currency)).size, count);
    for (const chart of page.charts ?? []) {
      assert.equal(chart.count, 8);
      for (const item of chart.items) {
        visited.add(item.label);
      }
    }
    page = ask("下一页", page, books);
  }
  assert.equal(visited.size, 40);
  assert.ok(page.text.includes("最后一页"));
});
