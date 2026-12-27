import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  chatRequestSchema,
  conversationTurnSchema,
  reviewCalendarsSchema,
} from "@milo/contracts";
import {
  type Calendar,
  calendarTarget,
  dailyAmount,
  monthCells,
} from "../components/assistant-ui/calendar-ui";
import { historyLabel } from "../components/assistant-ui/history-ui";
import { chatPayload } from "../lib/chat-context";

const month = "2026-11";
const historyMonth = "2026-12";
const calendar: Calendar = {
  month,
  through: "2026-11-05",
  account: 1,
  kind: "stock",
  currency: "CNY",
  days: [
    {
      date: "2026-11-01",
      profit: "0.00",
      calendarProfit: "0",
      status: "matched",
      entries: 0,
    },
    {
      date: "2026-11-03",
      profit: "-9.125",
      calendarProfit: "-1",
      status: "mismatch",
      entries: 5,
    },
    {
      date: "2026-11-04",
      profit: null,
      calendarProfit: "10.50",
      status: "incomplete",
      entries: 2,
    },
  ],
};
const previous = conversationTurnSchema.parse({
  id: randomUUID(),
  question: "11月的盈亏日历",
  answer: "11月日历",
  local: true,
  historyMonth,
  review: {
    kind: "ths",
    month: historyMonth,
    revision: randomUUID(),
    view: "calendar",
    calendar: { month, revision: randomUUID(), accounts: [1, 3] },
  },
  calendars: [
    calendar,
    { ...calendar, account: 3, kind: "fund", currency: null, days: [] },
  ],
});

test("a Monday-first calendar distinguishes absent days, recorded zero, missing amounts and dates after the cutoff", () => {
  const cells = monthCells(calendar);
  assert.equal(cells.length, 30);
  assert.equal(cells[0]?.column, 7);
  assert.equal(cells[0]?.label, "2026-11-01 星期日");
  assert.equal(cells[0]?.record?.profit, "0.00");
  assert.equal(cells[1]?.column, 1);
  assert.equal(cells[1]?.record, undefined);
  assert.equal(cells[1]?.afterCutoff, false);
  assert.equal(cells[2]?.record?.status, "mismatch");
  assert.equal(cells[2]?.record?.entries, 5);
  assert.equal(cells[3]?.record?.profit, null);
  assert.equal(cells[3]?.record?.calendarProfit, "10.50");
  assert.equal(cells[4]?.afterCutoff, false);
  assert.equal(cells[5]?.afterCutoff, true);
  assert.equal(cells.at(-1)?.label, "2026-11-30 星期一");
});

test("a fully sparse calendar still renders the exact month, including leap days and year boundaries", () => {
  for (const [key, count, column] of [
    ["2024-01", 31, 1],
    ["2024-02", 29, 4],
    ["2025-02", 28, 6],
    ["2026-12", 31, 2],
  ] as const) {
    const cells = monthCells({
      ...calendar,
      month: key,
      through: `${key}-${count}`,
      days: [],
    });
    assert.equal(cells.length, count);
    assert.equal(cells[0]?.column, column);
    assert.ok(cells.every((c) => !(c.afterCutoff || c.record)));
  }
});

test("daily labels preserve original decimals and never replace missing account profit with the other source", () => {
  const value = "1234567890123456789012345678.12345678901234567890";
  assert.equal(dailyAmount(value).text, `+${value}`);
  assert.equal(dailyAmount(value).sign, "盈");
  assert.equal(dailyAmount("-1e-99").sign, "亏");
  assert.equal(dailyAmount("-1e-99").text, "-1e-99");
  assert.equal(dailyAmount("-0.00").sign, "0");
  assert.equal(dailyAmount("0.00").text, "0.00");
  assert.equal(dailyAmount(null).sign, "缺");
  assert.equal(dailyAmount(null).text, "未提供");
  for (const invalid of [
    { ...calendar, through: "2026-11-02" },
    { ...calendar, days: [...calendar.days].reverse() },
    { ...calendar, days: [...calendar.days, calendar.days.at(-1)] },
    { ...calendar, month: historyMonth },
  ]) {
    assert.equal(reviewCalendarsSchema.safeParse([invalid]).success, false);
  }
});

test("a calendar follow-up stays on the original chat month and sends only the requested date and account", () => {
  assert.equal(
    historyLabel(historyMonth, previous.review),
    "盈亏日历 · 2026-11"
  );
  const target = calendarTarget(previous, historyMonth, false);
  assert.ok(target);
  assert.equal(target.messageId, `${previous.id}-answer`);
  assert.equal(target.after, previous.id);
  for (const topic of ["交易流水", "收益归因"] as const) {
    const request = target.request({ account: 1, date: "2026-11-03", topic });
    const question = `账户1 2026-11-03 的${topic}`;
    assert.ok(request);
    assert.deepEqual(request, {
      question,
      local: true,
      historyMonth,
      answer: null,
    });
    const result = chatPayload([previous, { ...request, id: randomUUID() }]);
    assert.deepEqual(chatRequestSchema.parse(JSON.parse(result.body)), {
      local: true,
      historyMonth,
      review: previous.review,
      messages: [{ role: "user", content: question }],
    });
    assert.ok(!result.body.includes("-9.125"));
  }
  const holdings = chatPayload([
    previous,
    { id: randomUUID(), question: "持仓", holdingsOnly: true, answer: null },
  ]);
  assert.deepEqual(JSON.parse(holdings.body), {
    holdingsOnly: true,
    messages: [{ role: "user", content: "持仓" }],
  });
});

test("disabled, interrupted, stale, holdings and other-month chats cannot submit calendar actions", () => {
  assert.equal(calendarTarget(previous, null, false), null);
  assert.equal(calendarTarget(previous, month, false), null);
  assert.equal(calendarTarget(previous, historyMonth, true), null);
  assert.equal(calendarTarget(undefined, historyMonth, false), null);
  for (const latest of [
    { ...previous, answer: null },
    { ...previous, holdingsOnly: true as const },
    { ...previous, local: undefined },
    { ...previous, calendars: undefined },
    { ...previous, review: undefined },
    {
      id: randomUUID(),
      question: "下一题",
      answer: "已答",
      local: true as const,
      historyMonth,
    },
  ]) {
    assert.equal(calendarTarget(latest, historyMonth, false), null);
  }
  const target = calendarTarget(previous, historyMonth, false);
  assert.ok(target);
  for (const [account, date] of [
    [2, "2026-11-03"],
    [3, "2026-11-03"],
    [1, "2026-11-02"],
    [1, "2026-11-06"],
    [1, "2026-12-03"],
  ] as const) {
    assert.equal(target.request({ account, date, topic: "收益归因" }), null);
  }
});
