import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type ChatResponse,
  chatRequestSchema,
  chatResponseSchema,
  parseTradePrices,
  type StoredThsMonth,
  type TradePriceBook,
  thsMonthSchema,
  tradePriceHeader,
} from "@milo/contracts";
import {
  isInvestigationRequest,
  isPersonalMemoryRequest,
  isTradeHabitRequest,
} from "@milo/domain";
import { localReview } from "./local-review.js";
import { habitQuery } from "./ths-habit-query.js";

const day = "2026-12-03";
const today = "2026-12-29";
const once = "我是不是经常追涨杀跌？拿实际交易记录分析一下。";
const none = () =>
  assert.fail("unexpected remote, model, snapshot or journal call");
const item = (symbol: string) => ({
  symbol,
  market: "SZ",
  type: "stock",
  profit: "-10",
  name: "样本股票",
});
const symbols = Array.from({ length: 8 }, (_, i) => `00010${i}`);
const items = symbols.map(item);
function trade(symbol: string, operation = "买入") {
  return {
    date: day,
    symbol,
    operation,
    name: "样本股票",
    price: "0.01",
    amount: "2",
    quantity: "200",
    fee: "0.11",
    cost: null,
    note: "示例决策记录",
  };
}
const data: StoredThsMonth = {
  ...thsMonthSchema.parse({
    month: "2026-12",
    through: today,
    accounts: [
      {
        externalId: "private:account-key",
        name: "测试账户",
        currency: null,
        kind: "stock",
        profit: "-80",
        sourceAsOf: null,
        cash: null,
        daily: [],
        cleared: [],
        transactions: [
          ...symbols.map((s, i) => trade(s, i === 1 ? "卖出" : "买入")),
          ...Array.from({ length: 6 }, () => trade("000100")),
          trade("000103", "卖出"),
        ],
        attribution: {
          items,
          total: "-80",
          days: [{ items, date: day, profit: "-80" }],
        },
      },
    ],
  }),
  revision: randomUUID(),
  importedAt: new Date().toISOString(),
};
const prices: TradePriceBook = {
  revision: randomUUID(),
  importedAt: new Date().toISOString(),
  rows: parseTradePrices(
    [
      tradePriceHeader.join(","),
      ...["103", "97", "102.99999"].map(
        (close, i) =>
          `${day},SZ,${symbols[i]},CNY,2026-12-01,100,2026-12-02,${close},前复权,${i === 1 ? "account-key" : "交易所月表"}`
      ),
    ].join("\n")
  ),
};
const empty: TradePriceBook = { revision: null, importedAt: null, rows: [] };

async function ask(
  question: string,
  prior?: ChatResponse,
  book: TradePriceBook | null = prices
) {
  const input = chatRequestSchema.parse({
    local: true,
    historyMonth: data.month,
    review: prior?.review,
    messages: [{ role: "user", content: question }],
  });
  return chatResponseSchema.parse(
    await localReview(
      input,
      {
        history: () => Promise.resolve(data),
        prices: book ? () => Promise.resolve(book) : none,
        plan: none,
        investigate: none,
        snapshots: none,
        journal: none,
      },
      new AbortController().signal,
      today
    )
  );
}

test("timing phrases reserve local execution and support a rolling year without swallowing explicit edits", () => {
  for (const question of [
    once,
    "上个月有没有追高",
    "根据实际交易记录分析我是否涨后买入、跌后卖出",
    "全面分析我的买卖时机",
    "最近三个月的追涨杀跌",
    "Do I chase rallies and panic sell?",
  ]) {
    assert.ok(isTradeHabitRequest(question), question);
    assert.ok(!isInvestigationRequest(question));
    const query = habitQuery(question, data, today);
    assert.ok(query && typeof query !== "string", question);
    assert.equal(query.view, "timing");
  }
  for (const question of [
    "过去一年有没有追涨杀跌",
    "Review my trading timing over the past year",
  ]) {
    const query = habitQuery(question, data, today);
    assert.ok(query && typeof query !== "string", question);
    assert.equal(query.period.start, "2025-12-30");
    assert.equal(query.period.end, today);
  }
  for (const question of [
    "记住我的投资原则不追涨",
    "我的投资原则：不追涨杀跌",
    "把第一条原则改为不追高",
  ]) {
    assert.ok(isPersonalMemoryRequest(question), question);
    assert.ok(!isTradeHabitRequest(question));
  }
  for (const q of [
    "账户1和账户2追涨杀跌",
    "600101追涨杀跌",
    "11月和12月的追涨杀跌",
    "按涨跌5%核对追涨杀跌",
    "追涨杀跌赚了多少",
    "2026-13-02追涨杀跌",
    "compare my trading timing with 2020",
  ]) {
    assert.equal(typeof habitQuery(q, data, today), "string", q);
  }
});
test("opening a group exposes only its two earlier closes and the matching ledger entries", async () => {
  const first = await ask(once);
  assert.equal(first.habits?.view, "timing");
  assert.equal(first.habits?.priceRevision, prices.revision);
  assert.equal(first.habits?.count, 8);
  assert.deepEqual(
    first.habits?.groups.slice(0, 4).map((g) => g.timing?.status),
    ["rise", "fall", "other", "mixed"]
  );
  for (const s of [
    "涨后买入 1 / 2 组",
    "跌后卖出 1 / 1 组",
    "缺少行情 4 组",
    "同日双向 1 组",
    "3 组的币种仅来自 CSV",
  ]) {
    assert.ok(first.text.includes(s), first.text);
  }
  const group = await ask("G1", first);
  assert.equal(group.habits?.evidence?.count, 7);
  for (const s of [
    "2026-12-01 收盘 100",
    "2026-12-02 收盘 103",
    "3.0000%",
    "前复权",
    "交易所月表",
  ]) {
    assert.ok(group.text.includes(s), group.text);
  }
  const next = await ask("下一页", group);
  const detail = await ask("E7", next);
  assert.ok(
    detail.text.includes("示例决策记录") && detail.text.includes("3.0000%")
  );
  const back = await ask("返回操作习惯", detail);
  assert.deepEqual(back.habits, first.habits);
  const sell = await ask("G2", back);
  assert.ok(sell.text.includes("-3.0000%"));
  assert.ok(!JSON.stringify(sell).includes("account-key"));
  const more = await ask("下一页", first);
  assert.equal(more.habits?.offset, 6);
  assert.ok((await ask("G7", more)).text.includes("未找到"));
  const copy = structuredClone(group);
  const row = copy.habits?.evidence?.rows[0];
  assert.ok(row);
  row.date = "2026-12-02";
  assert.ok(!chatResponseSchema.safeParse(copy).success);
});
test("old G/E ordinals and pages stop when the price revision changes, unrelated habits never read prices", async () => {
  const without = await ask(once, undefined, empty);
  assert.ok(without.text.includes("暂时无法判断"));
  assert.equal(without.habits?.priceRevision, null);
  const first = await ask("重新核对追涨杀跌", without);
  assert.equal(first.habits?.priceRevision, prices.revision);
  const group = await ask("G1", first);
  const changed = {
    ...empty,
    revision: randomUUID(),
    importedAt: new Date().toISOString(),
  };
  const results = await Promise.all([
    ask("G1", without),
    ask("下一页", first, changed),
    ask("E1", group, changed),
    ask("返回操作习惯", group, changed),
  ]);
  for (const turn of results) {
    assert.ok(turn.text.includes("行情已变更") && !turn.habits);
  }
  const stale = structuredClone(first);
  assert.ok(stale.review?.kind === "habits");
  stale.review.profileRevision = randomUUID();
  assert.ok(
    (await ask("G1", stale)).text.includes("重新核对所选月全部账户追涨杀跌")
  );
  assert.equal(
    (await ask("重新核对所选月全部账户追涨杀跌", stale)).habits?.view,
    "timing"
  );
  const changedScope = structuredClone(first);
  assert.ok(changedScope.habits);
  changedScope.habits.priceRevision = randomUUID();
  assert.ok(!chatResponseSchema.safeParse(changedScope).success);
  const freq = await ask("交易频率", group, null);
  assert.equal(freq.habits?.view, "days");
  assert.equal(freq.habits?.priceRevision, undefined);
});
