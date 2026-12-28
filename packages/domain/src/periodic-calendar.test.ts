import assert from "node:assert/strict";
import test from "node:test";
import {
  isPeriodicRequest,
  latestReviewDue,
  reviewWindow,
} from "./periodic-calendar.js";

test("Monday on the first of a month delivers distinct prior periods at 09:00 Shanghai", () => {
  const before = new Date("2027-03-01T08:59:59.999+08:00");
  assert.equal(latestReviewDue("weekly", before), "2027-02-22T01:00:00.000Z");
  assert.equal(latestReviewDue("monthly", before), "2027-02-01T01:00:00.000Z");
  const now = new Date("2027-03-01T09:00:00+08:00");
  for (const cadence of ["weekly", "monthly"] as const) {
    assert.equal(latestReviewDue(cadence, now), now.toISOString());
  }
  assert.deepEqual(reviewWindow("weekly", now.toISOString()), {
    start: "2027-02-22",
    end: "2027-02-28",
    nextDueAt: "2027-03-08T01:00:00.000Z",
  });
  assert.deepEqual(reviewWindow("monthly", now.toISOString()), {
    start: "2027-02-01",
    end: "2027-02-28",
    nextDueAt: "2027-04-01T01:00:00.000Z",
  });
});
test("leap day, year rollover, offline catch-up and invalid schedules", () => {
  assert.equal(
    reviewWindow("monthly", "2024-03-01T01:00:00Z").end,
    "2024-02-29"
  );
  const due = latestReviewDue("weekly", new Date("2027-01-11T00:59Z"));
  const window = reviewWindow("weekly", due);
  assert.deepEqual(window, {
    start: "2026-12-28",
    end: "2027-01-03",
    nextDueAt: "2027-01-11T01:00:00.000Z",
  });
  assert.equal(reviewWindow("weekly", window.nextDueAt).start, "2027-01-04");
  assert.throws(() => reviewWindow("weekly", "2026-12-29T01:00Z"), RangeError);
  assert.throws(() => reviewWindow("monthly", "2026-12-01T09:00Z"), RangeError);
});
test("local scheduling does not take over one-off ledger queries or company tracking", () => {
  for (const q of [
    "每周复盘",
    "帮我定期复盘",
    "每个月提醒我复盘",
    "我的复盘提醒",
    "取消交易周报",
    "开启月报",
    "关闭每月复盘提醒",
    "每周一帮我复盘上周的交易",
    "Monthly portfolio digest",
  ]) {
    assert.ok(isPeriodicRequest(q), q);
  }
  for (const q of [
    "查看12月报",
    "上个月的收益归因",
    "每月交易不超过5笔",
    "我每周交易了几次",
    "检查我的交易习惯",
    "每周帮我跟踪中芯国际毛利率环比变化",
    "按月比较收益",
    "请复盘上周交易",
    "上周报告发布了吗",
  ]) {
    assert.ok(!isPeriodicRequest(q), q);
  }
});

test("daily reviews select the last completed Beijing delivery even before the UTC date rolls over", () => {
  for (const instant of [
    "2027-01-01T00:00:00+08:00",
    "2027-01-01T08:59:59.999+08:00",
  ]) {
    assert.equal(
      latestReviewDue("daily", new Date(instant)),
      "2026-12-31T01:00:00.000Z"
    );
  }
  const due = latestReviewDue("daily", new Date("2027-01-01T09:00:00+08:00"));
  assert.equal(due, "2027-01-01T01:00:00.000Z");
  assert.deepEqual(reviewWindow("daily", due), {
    start: "2026-12-31",
    end: "2026-12-31",
    nextDueAt: "2027-01-02T01:00:00.000Z",
  });
  assert.equal(
    reviewWindow("daily", "2024-03-01T01:00:00Z").start,
    "2024-02-29"
  );
  assert.equal(
    reviewWindow("daily", "2026-12-28T01:00:00Z").start,
    "2026-12-27"
  );
  assert.throws(
    () => reviewWindow("daily", "2026-12-28T00:59:59Z"),
    RangeError
  );
});

test("a daily digest request stays local without taking over single dates, rules or issuer tracking", () => {
  for (const q of [
    "每日复盘",
    "每天帮我复盘昨天的交易",
    "开启日度复盘",
    "请订阅交易日报",
    "关闭日报提醒",
    "每天提醒我复盘交易",
    "每天给我发持仓日报",
    "daily portfolio digest",
    "查看日报",
    "取消我的日报",
    "每日复盘，仅原则偏差",
    "开启日报",
    "订阅每日报告",
    "12月6日的日报",
    "请帮我日报提醒",
    "把日报提醒关掉",
    "帮我查日报",
    "看看昨天日报中本金和现金",
    "每天跟踪中芯国际的毛利率，并把日报打开",
    "每天给我发持仓变化",
  ]) {
    assert.ok(isPeriodicRequest(q), q);
  }
  for (const q of [
    "每日交易不超过3笔",
    "每日跟踪英伟达的财报",
    "昨天的交易复盘",
    "上个月每天的盈亏",
    "按日比较收益",
    "12月27日报告的收益",
    "12月5日报告发布了吗",
    "查看12月5日报告",
    "查看昨天的收益归因",
    "每日盈亏",
    "人民日报今天提到哪些公司",
    "查看中国日报中的财报新闻",
    "每日跟踪中芯国际的财报并给我发送持仓公司的公告",
    "每天给我推送持仓股的财报",
    "12月5日发布了什么公告",
    "今日报价是多少",
    "今天是交易日吗，昨日报收多少",
    "这个月按日复盘交易流水",
  ]) {
    assert.ok(!isPeriodicRequest(q), q);
  }
});
