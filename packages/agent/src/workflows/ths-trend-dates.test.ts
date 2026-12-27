import assert from "node:assert/strict";
import test from "node:test";
import { parseTrendDates } from "./ths-trend-dates.js";

const today = "2026-12-16";
const ask = (q: string) => parseTrendDates(q, today);
const months = [
  { start: "2026-09-01", end: "2026-09-30" },
  { start: "2026-10-01", end: "2026-10-31" },
  { start: "2026-11-01", end: "2026-11-30" },
];
const weeks = [
  { start: "2026-11-30", end: "2026-12-06" },
  { start: "2026-12-07", end: "2026-12-13" },
  { start: "2026-12-14", end: today },
];

test("frequency words and repeated durations describe filters without introducing additional dates", () => {
  for (const [q, n, text] of [
    ["对比近三个月", 3, ""],
    ["近3月", 3, ""],
    ["最近三个月按月看", 3, "按月看"],
    ["最近三个月逐月改善", 3, "逐月改善"],
    ["最近三个月每月都亏", 3, "每月都亏"],
    ["最近三个月，哪些股票连续三个月都亏？", 3, "哪些股票连续三个月都亏？"],
    ["近四个月每个月都赚", 4, "每个月都赚"],
    ["过去五周逐周", 5, "逐周"],
    ["过去六周每周均亏", 6, "每周均亏"],
    ["近七天逐日改善", 7, "逐日改善"],
    ["最近八个季度每季度盈利", 8, "每季度盈利"],
    ["最近九个季度按季度看", 9, "按季度看"],
    ["近十个季度逐季度下滑", 10, "逐季度下滑"],
    ["近十一年每年都改善", 11, "每年都改善"],
    ["近十二个月每月都有收益", 12, "每月都有收益"],
  ] as const) {
    const result = ask(q);
    assert.ok(result && typeof result !== "string", q);
    assert.equal(result.periods.length, n, q);
    assert.equal(result.text, text, q);
  }
});

test("recent calendar months include the current partial month unless complete periods were requested", () => {
  const text = "哪些股票持续拖累我的收益，哪些股票正在改善？";
  assert.deepEqual(ask(`最近三个月，${text}`), {
    periods: [...months.slice(1), { start: "2026-12-01", end: today }],
    text,
  });
  for (const q of ["最近三个完整月", "过去 3 个完整自然月", "近三个完整月份"]) {
    assert.deepEqual(ask(q), { periods: months, text: "" }, q);
  }
  assert.deepEqual(parseTrendDates("最近3个月的收益", "2024-03-01"), {
    periods: [
      { start: "2024-01-01", end: "2024-01-31" },
      { start: "2024-02-01", end: "2024-02-29" },
      { start: "2024-03-01", end: "2024-03-01" },
    ],
    text: "收益",
  });
});

test("relative weeks use Mondays, including weeks that cross a year boundary", () => {
  for (const q of [
    "过去三周",
    "近3个星期",
    "上上周、上周和本周",
    "这周和上周和上上周",
  ]) {
    assert.deepEqual(ask(q), { periods: weeks, text: "" }, q);
  }
  assert.deepEqual(parseTrendDates("近三个完整周", "2026-01-05"), {
    periods: [
      { start: "2025-12-15", end: "2025-12-21" },
      { start: "2025-12-22", end: "2025-12-28" },
      { start: "2025-12-29", end: "2026-01-04" },
    ],
    text: "",
  });
});

test("quarter and year lists use chronological natural periods", () => {
  const quarters = [
    { start: "2026-01-01", end: "2026-03-31" },
    { start: "2026-04-01", end: "2026-06-30" },
    { start: "2026-07-01", end: "2026-09-30" },
  ];
  for (const q of [
    "最近三个完整季度",
    "2026Q3、Q1、Q2",
    "第一季度、第二季度与第三季度",
  ]) {
    assert.deepEqual(ask(q), { periods: quarters, text: "" }, q);
  }
  assert.deepEqual(ask("最近三季度的趋势"), {
    periods: [...quarters.slice(1), { start: "2026-10-01", end: today }],
    text: "趋势",
  });
  for (const q of ["前年、去年和今年", "2024年、2025年、2026年", "过去三年"]) {
    assert.deepEqual(
      ask(q),
      {
        periods: [
          { start: "2024-01-01", end: "2024-12-31" },
          { start: "2025-01-01", end: "2025-12-31" },
          { start: "2026-01-01", end: today },
        ],
        text: "",
      },
      q
    );
  }
});

test("explicit date lists and daily trends keep day boundaries, including leap days", () => {
  for (const [q, text] of [
    ["12月14日、12月15日、12月16日", ""],
    ["十二月十四日、十五日和十六日", ""],
    ["前天、昨天、今天", ""],
    ["最近三天按日归因", "按日归因"],
    ["过去3天的收益趋势", "收益趋势"],
  ] as const) {
    assert.deepEqual(
      ask(q),
      {
        periods: ["2026-12-14", "2026-12-15", today].map((d) => ({
          start: d,
          end: d,
        })),
        text,
      },
      q
    );
  }
  assert.deepEqual(parseTrendDates("最近三天每日盈亏", "2024-03-01"), {
    periods: ["2024-02-28", "2024-02-29", "2024-03-01"].map((d) => ({
      start: d,
      end: d,
    })),
    text: "每日盈亏",
  });
});

test("multiple disjoint ranges retain both ends and leave security and filter wording intact", () => {
  for (const [q, text] of [
    ["9月、10月和11月", ""],
    ["11月、10月和9月的股票和基金", "股票和基金"],
    ["对比二〇二六年九月、十月、十一月的收益归因", "收益归因"],
    ["账户1在9月、10月和11月000001的趋势", "账户1 000001的趋势"],
    ["和而泰9月、10月和11月收益", "和而泰收益"],
    ["账户1的比亚迪9月、10月和11月收益占比", "账户1的比亚迪收益占比"],
    ["00700.HK上上个月、上个月和9月的收益", "00700.HK收益"],
  ] as const) {
    assert.deepEqual(ask(q), { periods: months, text }, q);
  }
  assert.deepEqual(
    ask(
      "对比三个不连续区间：9月1日到5日、10月1日到5日和11月1日到5日，哪些股票改善？"
    ),
    {
      periods: months.map(({ start }) => ({
        start,
        end: start.replace("01", "05"),
      })),
      text: "哪些股票改善？",
    }
  );
  assert.deepEqual(ask("2025年9月、10月、11月"), {
    periods: months.map(({ start, end }) => ({
      start: start.replace("2026", "2025"),
      end: end.replace("2026", "2025"),
    })),
    text: "",
  });
});

test("the period limit is inclusive, with no partial result for bad coverage or mixed requests", () => {
  for (const q of ["最近十二个月", "近12个月"]) {
    const result = ask(q);
    assert.ok(result && typeof result !== "string");
    assert.equal(result.periods.length, 12);
    assert.equal(result.periods[0]?.start, "2026-01-01");
    assert.equal(result.periods.at(-1)?.end, today);
  }
  for (const q of [
    "近13周",
    "最近十三个月",
    "最近0个季度",
    "近10000年",
    "最近3个交易日逐日对比",
    "2026-02-29、2026-03-01、2026-04-01",
    "2026年、2027年和2028年",
    "上周、本周、下周",
    "11月、11月和12月",
    "上月、上周、上上周",
    "12月1日到7日、12月7日到10日和12月11日到13日",
    "9月、10月和13月",
    "9月、10月、12月17日",
    "9月、10月、11月同比",
    "最近三个月和去年",
    "1800年至2000年、2020年和2021年",
    Array.from({ length: 13 }, (_, i) => `${2000 + i}年`).join("、"),
  ]) {
    assert.equal(typeof ask(q), "string", q);
  }
});

test("ordinary ranges, pairs, references, holdings and ledger queries remain with their existing routes", () => {
  for (const q of [
    "上月的交易流水",
    "最近一笔卖出",
    "清仓记录",
    "所选月",
    "最近两个月",
    "近7天区间归因",
    "近七天的收益",
    "近7天交易流水",
    "上周和本周比，哪些股票由盈转亏？",
    "上上周到上周与本周的仓位",
    "2026年1月9日和2026年1月15日的卖出流水",
    "11月、12月的仓位和成本",
    "今年和去年的清仓记录",
    "对比9月1日至5日、10月1日至5日的收益",
    "对比#2026-12、#2026-11和#2026-10",
    "账户1和账户2和账户3",
    "600519、000001和00700.HK的收益",
  ]) {
    assert.equal(ask(q), undefined, q);
  }
});
