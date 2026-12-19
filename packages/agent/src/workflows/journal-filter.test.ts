import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  parseTradeCsv,
  type TradeJournal,
  tradeCsvHeader,
} from "@milo/contracts";
import { hasUnknownTicker, reviewJournal } from "./journal-review.js";
import { reviewPeriod } from "./review-period.js";

const today = "2026-11-30";
const journal: TradeJournal = {
  entries: parseTradeCsv(
    [
      tradeCsvHeader.join(","),
      "T04,2026-10-12,示例账户,DEMO-A,示例甲,CNY,买入,200,11,4,",
      "T05,2026-10-13,示例账户,DEMO-A,示例甲,CNY,分红,,20,1,",
      "T06,2026-10-13,示例账户,DEMO-A,示例甲,CNY,卖出,100,15,2,",
      "T07,2026-10-13,副账户,DEMO-B,示例乙,CNY,买入,10,6,0,",
      "T08,2026-10-14,示例账户,DEMO-A,示例甲,CNY,估值,,13,0,",
    ].join("\n")
  ),
  importedAt: "2026-10-15T00:00:00.000Z",
  revision: randomUUID(),
};

const ask = (q: string, prior?: ReturnType<typeof reviewJournal>["review"]) =>
  reviewJournal(
    journal,
    q,
    today,
    prior?.kind === "journal" ? prior : undefined
  );

test("unknown securities cannot reuse a previously matched symbol or widen to all accounts", () => {
  const prior = ask("复盘交易 #T06").review;
  for (const text of [
    "只看上个月 AAPL 的收益",
    "只看示例账户 aapl 的盈利",
    "上个月只看不存在的账户盈亏",
    "2026年10月不存在的账户盈亏",
    "2026年10月 AAPL 赚了多少",
    "只看示例账户 000001.SH 复盘",
    "只看上个月陌生公司的收益",
    "只看 demo-a 和 unknown 的盈亏",
  ]) {
    for (const previous of [undefined, prior]) {
      const answer = ask(text, previous);
      assert.ok(answer.text.includes("未找到唯一匹配"), text);
      assert.equal(answer.charts, undefined);
    }
  }
  assert.ok(ask("只看上个月的收益", prior).text.includes("DEMO-A"));
  assert.ok(ask("最近一笔 demo-a 卖出").text.includes("#T06"));
});

test("known account and security names may contain Latin text without allowing partial tickers", () => {
  const known = ["DEMO-A", "510300.SH", "沪深300ETF", "broker 1", "2330", "A"];
  for (const text of [
    "2026Q4 demo-a",
    "去年q3 510300.sh",
    "沪深300ETF",
    "BROKER 1",
    "2026-10-12至2026-10-14",
    "假设把A降到10.25%",
  ]) {
    assert.equal(hasUnknownTicker(text, known), false, text);
  }
  for (const text of [
    "只看510300",
    "2330.TW",
    "DEMO-B",
    "aaPL",
    "不是a而是b",
    "510300.hk",
  ]) {
    assert.equal(hasUnknownTicker(text, known), true, text);
  }
});

test("the previous fill is before an anchored dividend and a holding counterfactual retains its sale", () => {
  const dividend = ask("复盘交易 #t05");
  const earlier = ask("上一笔交易", dividend.review);
  assert.ok(earlier.text.includes("#T04") && !earlier.text.includes("#T06"));
  const sale = ask("复盘交易 #t06");
  const comparison = ask("我如果当时没卖呢", sale.review);
  assert.ok(
    comparison.text.includes("-198") && comparison.text.includes("#T08")
  );
  assert.ok(ask("只看刚才那一笔", sale.review).text.includes("#T06"));
});

test("an explicit transaction does not override contradictory dates or filters", () => {
  for (const q of [
    "只看副账户 #T06",
    "DEMO-B 的 #T06",
    "复盘2026-10-14的 #T06",
  ]) {
    assert.ok(ask(q).text.includes("没有找到匹配的交易"), q);
  }
});

test("resolve unambiguous shorthand end dates and refuse partial periods instead of picking one date", () => {
  for (const q of [
    "2026年10月12日至14日",
    "2026年10月12号到10月14号",
    "2026-10-12 到 10-14",
    "2026-10-12 至 2026-10-14",
  ]) {
    assert.deepEqual(
      reviewPeriod(q, today),
      { start: "2026-10-12", end: "2026-10-14" },
      q
    );
  }
  for (const q of [
    "今年上半年",
    "2026年10月上旬",
    "今年前三季度",
    "2026-10到2026-11",
    "2026年10月12日到上周",
    "2026年10月12日至32日",
    "2026年10月12日至10日",
    "10月12号",
  ]) {
    assert.equal(typeof reviewPeriod(q, today), "string", q);
  }
  const { text } = ask("2026年10月12日至14日的收益");
  assert.ok(
    text.includes("2026-10-12 至 2026-10-14") && text.includes("已实现 +396")
  );
});

test("relative month and quarter cannot be moved by a stray 上 in an account or instrument", () => {
  assert.deepEqual(reviewPeriod("本月上海账户收益", today), {
    start: "2026-11-01",
    end: today,
  });
  assert.deepEqual(reviewPeriod("本季度上证", today), {
    start: "2026-10-01",
    end: "2026-12-31",
  });
  assert.deepEqual(reviewPeriod("今年以来的收益", today), {
    start: "2026-01-01",
    end: today,
  });
  assert.deepEqual(reviewPeriod("2026年10月13日到今天", today), {
    start: "2026-10-13",
    end: today,
  });
});
