import assert from "node:assert/strict";
import test from "node:test";
import type { Period } from "./review-period.js";
import { parseComparisonDates } from "./ths-comparison-dates.js";

const today = "2026-12-16";
const ask = (question: string, prior?: Period) =>
  parseComparisonDates(question, today, prior);
const week = { start: "2026-12-14", end: today };
const previous = { start: "2026-12-07", end: "2026-12-13" };
const weeks = { earlier: previous, later: week };
const months = {
  earlier: { start: "2026-11-01", end: "2026-11-30" },
  later: { start: "2026-12-01", end: today },
};

test("named weeks and months compare in chronological order and end on the supplied Shanghai day", () => {
  for (const question of [
    "本周和上周",
    "上周与本周",
    "上周相比本周",
    "上周VS这周",
    "本周对比上周",
    "这周比上周",
    "这个星期跟上个星期相比",
  ]) {
    assert.deepEqual(ask(question), { ...weeks, text: "" }, question);
  }
  for (const question of [
    "上个月比这个月",
    "11月与12月",
    "2026-11 vs 2026-12",
    "2026年12月和2026年11月相比",
  ]) {
    assert.deepEqual(ask(question), { ...months, text: "" }, question);
  }
  assert.deepEqual(parseComparisonDates("本月和上月", "2024-03-01"), {
    earlier: { start: "2024-02-01", end: "2024-02-29" },
    later: { start: "2024-03-01", end: "2024-03-01" },
    text: "",
  });
});

test("keeps account, instrument and reversal filters without the comparison wording", () => {
  for (const [q, text] of [
    ["对比这周和上周的收益归因", "收益归因"],
    ["对比本周、上周的收益归因", "收益归因"],
    ["和上周相比，这周收益如何？", "收益如何？"],
    ["这周和上周比，哪些股票从赚钱变成亏钱？", "哪些股票从赚钱变成亏钱？"],
    ["本周与上周相比，账户1哪些股票扭亏？", "账户1哪些股票扭亏？"],
    ["账户1的比亚迪这周跟上周的收益", "账户1的比亚迪收益"],
    ["账户1本周和上周000001的收益", "账户1 000001的收益"],
    ["SH600519在本周和上周的盈亏", "SH600519盈亏"],
    ["00700.HK上周与本周收益占比", "00700.HK收益占比"],
    ["和而泰这周和上周收益", "和而泰收益"],
    ["和而泰这周比上周收益", "和而泰收益"],
    ["本周盈利和亏损比上周变化多少", "盈利和亏损变化多少"],
    ["比较上周和本周的股票和基金", "股票和基金"],
  ] as const) {
    assert.deepEqual(ask(q), { ...weeks, text }, q);
  }
});

test("two individual days and two complete custom ranges keep their own boundaries", () => {
  for (const question of [
    "对比12月1日与12月7日",
    "2026-12-07和2026-12-01",
    "2026/12/01vs2026/12/07",
  ]) {
    assert.deepEqual(
      ask(question),
      {
        earlier: { start: "2026-12-01", end: "2026-12-01" },
        later: { start: "2026-12-07", end: "2026-12-07" },
        text: "",
      },
      question
    );
  }
  for (const question of [
    "2026-11-01至2026-11-15 VS 2026-12-01至2026-12-15的收益",
    "12月1日到15号和11月1日到15日的收益",
    "对比从11月1日至11月15日和从12月1日至12月15日的收益",
  ]) {
    assert.deepEqual(
      ask(question),
      {
        earlier: { start: "2026-11-01", end: "2026-11-15" },
        later: { start: "2026-12-01", end: "2026-12-15" },
        text: "收益",
      },
      question
    );
  }
});

test("quarters and years use the existing calendar rules", () => {
  for (const question of [
    "上个季度和本季度",
    "2026Q3对比2026Q4",
    "第三季度比第四季度",
  ]) {
    assert.deepEqual(
      ask(question),
      {
        earlier: { start: "2026-07-01", end: "2026-09-30" },
        later: { start: "2026-10-01", end: today },
        text: "",
      },
      question
    );
  }
  assert.deepEqual(ask("今年与去年的收益"), {
    earlier: { start: "2025-01-01", end: "2025-12-31" },
    later: { start: "2026-01-01", end: today },
    text: "收益",
  });
});

test("an explicit comparison follow-up can use the prior single period, without copying its metadata", () => {
  const prior = { ...week, versions: ["private"] };
  for (const question of [
    "和上周比呢",
    "与上周相比呢",
    "对比上周呢",
    "比上周呢",
  ]) {
    assert.deepEqual(ask(question, prior), { ...weeks, text: "呢" }, question);
  }
  assert.deepEqual(ask("跟本周比呢", previous), { ...weeks, text: "呢" });
  assert.deepEqual(ask("11月和12月", prior), { ...months, text: "" });
  assert.equal(typeof ask("跟本周比呢", prior), "string");
  assert.equal(
    typeof ask("跟本周比呢", { start: "invalid", end: today }),
    "string"
  );
});

test("single ranges, multiple securities, references and undated comparisons are left to the existing workflow", () => {
  for (const question of [
    "相比",
    "对比账户1和账户2",
    "和上一笔相比",
    "收益和亏损",
    "比亚迪本周的盈亏",
    "本周的占比",
    "本周和上次一样",
    "12月1日至12月7日的盈利和亏损",
    "从上上周到上周",
    "2026-11-01至2026-11-30",
    "上周呢",
    "本月以来",
    "账户1和账户2本周收益",
    "000001和600519",
    "00700.HK与SH600519的收益",
    "对比#2026-12与#2026-11",
    "2026-12-01、2026-12-07",
  ]) {
    assert.equal(ask(question), undefined, question);
    assert.equal(ask(question, week), undefined, question);
  }
});

test("rejects three periods, invalid dates, future days, overlap and implicit year or month comparisons", () => {
  for (const question of [
    "上上周和上周和这周",
    "10月、11月和12月",
    "上周五和本周",
    "12月32日和昨天",
    "2025-02-29对比2024-02-29",
    "2026-13和11月",
    "本月和下个月",
    "去年与明年",
    "12月1日到12月17日和上月",
    "2027年与2026年",
    "上月和11月",
    "本周与本月",
    "12月1日到7日和12月7日到12月10日",
    "本周同比",
    "本月环比",
    "今年与去年同期相比",
  ]) {
    assert.equal(typeof ask(question), "string", question);
  }
});
