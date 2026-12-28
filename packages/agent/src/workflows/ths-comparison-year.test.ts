import assert from "node:assert/strict";
import test from "node:test";
import { parseComparisonDates } from "./ths-comparison-dates.js";

const today = "2026-12-16";
const october = { start: "2025-10-01", end: "2025-10-31" };
const november = { start: "2025-11-01", end: "2025-11-30" };
const pair = { earlier: october, later: november };
const crossYear = {
  earlier: { start: "2025-12-01", end: "2025-12-31" },
  later: { start: "2026-01-01", end: "2026-01-31" },
};

test("the leading calendar year applies to the following bare month before sorting", () => {
  for (const [q, text] of [
    ["2025年10月和11月", ""],
    ["2025 年 10 月对比 11 月的收益", "收益"],
    ["去年10月与11月的交易流水", "交易流水"],
    ["对比2025年10月、11月的收益归因", "收益归因"],
    ["和2025年10月相比，11月收益", "收益"],
    ["2025年11月跟10月比呢", "呢"],
  ] as const) {
    assert.deepEqual(parseComparisonDates(q, today), { ...pair, text }, q);
  }
  // A past month can be later in the calendar than today's month.
  assert.deepEqual(parseComparisonDates("2025年10月和11月", "2026-02-01"), {
    ...pair,
    text: "",
  });
});

test("an explicit cross-year comparison works in either order, but no rollover is guessed", () => {
  for (const q of [
    "2025年12月和2026年1月",
    "2026年1月对比2025年12月",
    "去年12月与今年1月",
  ]) {
    assert.deepEqual(
      parseComparisonDates(q, today),
      { ...crossYear, text: "" },
      q
    );
  }
  for (const q of [
    "2025年12月和1月",
    "去年12月对比1月",
    "2025年10月和10月",
    "2025年10月和13月",
    "2025年10月和11月同比",
  ]) {
    assert.equal(typeof parseComparisonDates(q, today), "string", q);
  }
});

test("a relative month still uses the supplied day and an explicit year takes precedence", () => {
  for (const q of [
    "2025年10月和上月",
    "上月对比2025年10月",
    "2025年10月和2026年11月",
  ]) {
    assert.deepEqual(
      parseComparisonDates(q, today),
      {
        earlier: october,
        later: { start: "2026-11-01", end: "2026-11-30" },
        text: "",
      },
      q
    );
  }
  assert.deepEqual(parseComparisonDates("2025年10月与本月", today), {
    earlier: october,
    later: { start: "2026-12-01", end: today },
    text: "",
  });
});

test("year inheritance leaves security names, references and filters intact", () => {
  for (const [q, text] of [
    ["和而泰2025年10月和11月的收益", "和而泰收益"],
    ["2025年10月和11月的比亚迪收益", "比亚迪收益"],
    ["2025年10月与11月的东方十月基金收益", "东方十月基金收益"],
    ["账户1在2025年10月和11月000001的收益", "账户1 000001的收益"],
  ] as const) {
    assert.deepEqual(
      parseComparisonDates(q, today, undefined, ["东方十月基金"]),
      { ...pair, text },
      q
    );
  }
  assert.equal(
    parseComparisonDates("对比#2025-10与#2025-11", today),
    undefined
  );
});

test("shared years respect leap days, quarters and exact day intervals", () => {
  for (const [q, start, end] of [
    ["2024年2月28日和2月29日", "2024-02-29", "2024-02-29"],
    ["2025年Q1和Q2", "2025-04-01", "2025-06-30"],
    ["2025年10月1日到3日和11月2日到4日", "2025-11-02", "2025-11-04"],
    ["2025-10和11月", "2025-11-01", "2025-11-30"],
  ] as const) {
    const result = parseComparisonDates(q, today);
    assert.ok(result && typeof result !== "string", q);
    assert.deepEqual(result.later, { start, end }, q);
  }
  assert.equal(
    typeof parseComparisonDates("2025年2月28日和2月29日", "2028-12-01"),
    "string"
  );
});

test("named companion views accept two explicit dates without inferring a year-on-year period", () => {
  for (const view of ["仓位变化", "交易流水", "清仓记录"]) {
    assert.deepEqual(
      parseComparisonDates(`2025年10月和11月这只的同期${view}`, today),
      { ...pair, text: `这只的${view}` }
    );
  }
  assert.equal(
    typeof parseComparisonDates("今年与去年同期相比", today),
    "string"
  );
});

test("each whole-year expression retains its own bounds and the comparison topic", () => {
  for (const [q, text] of [
    ["2025年全年和2026年全年", ""],
    ["今年全年对比去年整年的收益归因", "收益归因"],
    ["对比2025年度和2026年度的交易时间线", "交易时间线"],
  ] as const) {
    assert.deepEqual(
      parseComparisonDates(q, today),
      {
        earlier: { start: "2025-01-01", end: "2025-12-31" },
        later: { start: "2026-01-01", end: today },
        text,
      },
      q
    );
  }
});
