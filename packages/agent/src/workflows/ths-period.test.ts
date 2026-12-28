import assert from "node:assert/strict";
import test from "node:test";
import { dateLikeSecurityNames, parseThsPeriod } from "./ths-period.js";

const today = "2026-12-16"; // Wednesday in Shanghai.
const ask = (question: string) => parseThsPeriod(question, today);

test("relative attribution dates use Monday weeks and stop at the supplied Shanghai day", () => {
  for (const [question, start, end, text] of [
    ["本周主要赚在哪？", "2026-12-14", today, "主要赚在哪？"],
    ["上周呢？", "2026-12-07", "2026-12-13", "呢？"],
    ["今年以来的收益", "2026-01-01", today, "收益"],
    ["本季度", "2026-10-01", today, ""],
    ["近7天的贡献", "2026-12-10", today, "贡献"],
    ["过去 1 天", today, today, ""],
    ["昨天亏在哪", "2026-12-15", "2026-12-15", "亏在哪"],
    ["本月每日盈亏", "2026-12-01", today, "每日盈亏"],
    ["本月以来", "2026-12-01", today, ""],
    ["2026-12至今", "2026-12-01", today, ""],
    ["2026年12月", "2026-12-01", today, ""],
    ["2026Q4", "2026-10-01", today, ""],
    ["去年第三季度", "2025-07-01", "2025-09-30", ""],
    ["上季度账户1", "2026-07-01", "2026-09-30", "账户1"],
    ["2024-02收益归因", "2024-02-01", "2024-02-29", "收益归因"],
  ] as const) {
    assert.deepEqual(ask(question), { start, end, text }, question);
  }
  assert.deepEqual(parseThsPeriod("上周", "2026-01-02"), {
    start: "2025-12-22",
    end: "2025-12-28",
    text: "",
  });
});

test("two periods back uses calendar boundaries instead of matching just 上周 or 上月", () => {
  for (const [question, start, end, text] of [
    ["上上周呢？", "2026-11-30", "2026-12-06", "呢？"],
    ["上上个星期的收益", "2026-11-30", "2026-12-06", "收益"],
    ["上上月", "2026-10-01", "2026-10-31", ""],
    ["上上个月的归因", "2026-10-01", "2026-10-31", "归因"],
    ["上上季度", "2026-04-01", "2026-06-30", ""],
    ["上上个季度至今", "2026-04-01", today, ""],
    ["上一季度", "2026-07-01", "2026-09-30", ""],
    ["从上上周至上周的盈亏", "2026-11-30", "2026-12-13", "盈亏"],
    ["00700.HK上上周收益", "2026-11-30", "2026-12-06", "00700.HK收益"],
  ] as const) {
    assert.deepEqual(ask(question), { start, end, text }, question);
  }
  assert.deepEqual(parseThsPeriod("上上个月", "2024-04-30"), {
    start: "2024-02-01",
    end: "2024-02-29",
    text: "",
  });
  assert.deepEqual(parseThsPeriod("上上季度", "2026-01-01"), {
    start: "2025-07-01",
    end: "2025-09-30",
    text: "",
  });
  assert.deepEqual(parseThsPeriod("上上周", "2026-01-12"), {
    start: "2025-12-29",
    end: "2026-01-04",
    text: "",
  });
});

test("single days and cross-month ranges leave the rest of the question intact", () => {
  for (const [question, start, end, text] of [
    ["2026-12-12到2026-12-15", "2026-12-12", "2026-12-15", ""],
    ["12月1日到12月7日", "2026-12-01", "2026-12-07", ""],
    [
      "复盘从11月28日到12月7日的股票收益",
      "2026-11-28",
      "2026-12-07",
      "复盘股票收益",
    ],
    ["2025 年 11 月 30 日至12月1日", "2025-11-30", "2025-12-01", ""],
    ["12月1日至7号", "2026-12-01", "2026-12-07", ""],
    ["从2026/11/30至今", "2026-11-30", today, ""],
    ["2026-11-30 到 12-07 的交易流水", "2026-11-30", "2026-12-07", "交易流水"],
    ["2025年12月31日到2026年1月1日", "2025-12-31", "2026-01-01", ""],
    ["账户1在2024-02-29的收益", "2024-02-29", "2024-02-29", "账户1收益"],
    ["今年12月12日 #1-2", "2026-12-12", "2026-12-12", "#1-2"],
    ["账户1本周000001的收益", "2026-12-14", today, "账户1 000001的收益"],
    ["上周三一重工的收益", "2026-12-07", "2026-12-13", "三一重工的收益"],
    ["2026年12月000001的收益", "2026-12-01", today, "000001的收益"],
    ["SH600519在12月1日的收益", "2026-12-01", "2026-12-01", "SH600519收益"],
  ] as const) {
    assert.deepEqual(ask(question), { start, end, text }, question);
  }
});

test("references, selected-month wording, security codes and calendar views do not request another period", () => {
  for (const question of [
    "每日盈亏",
    "月报",
    "当月",
    "所选月",
    "所选月份的日历",
    "逐日收益",
    "00700.HK 盈亏",
    "000001日收益",
    "600519",
    "SH600000",
    "SH600519日收益",
    "HK.0700日收益",
    "600519.SH日盈亏",
    "天齐锂业收益",
    "复盘 #2026-12",
    "交易 #1-3",
    "#C1-3",
    "上次卖出",
    "最近一笔交易",
    "下一页",
  ]) {
    assert.equal(ask(question), undefined, question);
  }
});

test("invalid dates, partial periods, multiple intervals and comparisons never become one period", () => {
  for (const question of [
    "12月32日",
    "2025-02-29",
    "2026年13月",
    "近0天",
    "近7个交易日",
    "上周五",
    "上上上周",
    "上 上个月",
    "上上周和上周",
    "上上个月与本月相比",
    "上上季度和上季度",
    "上上周到上周和本周",
    "2026-12至今与上月",
    "本月以来和上月",
    "今年前三季度",
    "今年上半年",
    "12月上旬",
    "11月底",
    "从12月1日",
    "截至12月1号",
    "12月1日之后",
    "2026-12-01到",
    "12月7日到1日",
    "12月1日到上周",
    "上周与本周",
    "上周比上月",
    "今年同比",
    "当月与上月",
    "2026-12-01和2026-12-05",
    "12月1日、12月7日",
    "12月1日到7日和12月8日到14日",
    "2026-11-01至2026-11-15 VS 2026-12-01至2026-12-15",
  ]) {
    assert.equal(typeof ask(question), "string", question);
  }
});

test("a future day or explicit end date is rejected instead of silently trimming the range", () => {
  for (const question of [
    "2027年",
    "2027年第一季度",
    "2027-01",
    "明年",
    "2026-12-17",
    "12月1日到12月31日",
    "12月1日到17日",
  ]) {
    assert.equal(typeof ask(question), "string", question);
  }
});

test("whole-year qualifiers belong only to an explicit calendar year", () => {
  for (const [q, text] of [
    ["去年全年收益归因", "收益归因"],
    ["2025年全年交易时间线", "交易时间线"],
    ["2025年度收益归因", "收益归因"],
    ["去年整年", ""],
    ["去年一整年", ""],
    ["去年全年的收益", "收益"],
    ["2025 年 全年 的交易流水", "交易流水"],
    ["账户1在2025年全年000101的收益", "账户1 000101的收益"],
  ] as const) {
    assert.deepEqual(
      ask(q),
      { start: "2025-01-01", end: "2025-12-31", text },
      q
    );
  }
  assert.deepEqual(ask("今年全年的收益曲线"), {
    start: "2026-01-01",
    end: today,
    text: "收益曲线",
  });
  assert.deepEqual(ask("从2024年全年到2025年全年的收益"), {
    start: "2024-01-01",
    end: "2025-12-31",
    text: "收益",
  });
});

test("year qualifiers cannot hide unsupported, conflicting, or future dates", () => {
  for (const q of ["全年", "全年复盘", "整年", "一整年", "年度收益"]) {
    assert.equal(ask(q), undefined, q);
  }
  for (const q of [
    "去年上半年",
    "2025年度下半年",
    "去年全年11月",
    "2025年度2月",
    "去年全年和今年全年",
    "去年全年以来",
    "2027年全年",
    "2025年全年到2024年全年",
  ]) {
    assert.equal(typeof ask(q), "string", q);
  }
});

test("an annual date preserves a known instrument's complete name", () => {
  for (const [q, name] of [
    ["去年全年成长基金a收益", "全年成长基金a"],
    ["2025年度量科技收益", "度量科技"],
    ["去年全年的明月基金收益", "明月基金"],
    ["去年全年的远山2025年度基金收益", "远山2025年度基金"],
  ] as const) {
    const names = dateLikeSecurityNames(q, [
      {
        name: "模拟账户",
        kind: "stock",
        currency: "CNY",
        externalId: "sample",
        cash: null,
        sourceAsOf: null,
        transactions: [],
        daily: [],
        cleared: [],
        profit: null,
        attribution: {
          total: null,
          days: [],
          items: [
            {
              name: name.toUpperCase(),
              type: "stock",
              market: "SZ",
              symbol: "000123",
              profit: null,
            },
          ],
        },
      },
    ]);
    assert.deepEqual(
      parseThsPeriod(q, today, names),
      {
        start: "2025-01-01",
        end: "2025-12-31",
        text: `${name}收益`,
      },
      q
    );
  }
});
