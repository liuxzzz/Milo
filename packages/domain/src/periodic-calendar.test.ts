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
