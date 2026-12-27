import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { conversationTurnSchema, reviewCurvesSchema } from "@milo/contracts";
import {
  type Curve,
  curvePlot,
  curveTarget,
  drawdownTopics,
  locateDay,
  metricLabel,
  returnLabel,
} from "../components/assistant-ui/curve-ui";
import { historyLabel } from "../components/assistant-ui/history-ui";
import { bindReviewAction } from "../components/assistant-ui/review-action";
import { chatPayload } from "../lib/chat-context";

const historyMonth = "2026-12";
const invalidGeometry = /NaN|Infinity/u;
const curve: Curve = {
  account: 1,
  start: "2026-11-01",
  end: "2026-11-30",
  kind: "fund",
  currency: "CNY",
  points: [
    { date: "2026-10-31", netValue: "1.00", returnPct: "0", drawdownPct: "0" },
    { date: "2026-11-02", netValue: "1.2", returnPct: "20", drawdownPct: "0" },
    {
      date: "2026-11-05",
      netValue: "0.9",
      returnPct: "-10",
      drawdownPct: "25",
    },
    {
      date: "2026-11-20",
      netValue: "1.2000",
      returnPct: "20",
      drawdownPct: "0",
    },
  ],
  maxDrawdownPct: "25",
  drawdown: {
    peak: "2026-11-02",
    trough: "2026-11-05",
    recovery: "2026-11-20",
  },
};
const flat: Curve = {
  ...curve,
  account: 3,
  kind: "stock",
  currency: null,
  maxDrawdownPct: "0",
  drawdown: null,
  points: curve.points.slice(1).map(({ date }) => ({
    date,
    netValue: "1.234567890123456789",
    returnPct: "0",
    drawdownPct: "0",
  })),
};

const previous = conversationTurnSchema.parse({
  id: randomUUID(),
  question: "11月的收益曲线和最大回撤",
  answer: "历史净值",
  historyMonth,
  local: true,
  review: {
    kind: "ths",
    month: historyMonth,
    revision: randomUUID(),
    view: "curve",
    curve: {
      start: curve.start,
      end: curve.end,
      versions: [randomUUID()],
      accounts: [1, 3],
    },
  },
  curves: [curve, flat],
});

test("curve coordinates reflect elapsed calendar time and signed cumulative returns", () => {
  const plot = curvePlot(curve);
  assert.equal(plot.span, 20);
  assert.deepEqual(
    plot.rows.map((p) => p.x),
    [0, 10, 25, 100]
  );
  assert.ok(plot.rows[0]?.initial);
  assert.equal(plot.peak?.y, 0);
  assert.equal(plot.trough?.y, 100);
  assert.equal(plot.recovery?.x, 100);
  assert.equal(plot.recovery?.netValue, "1.2000");
  assert.equal(plot.ticks[0]?.y, plot.rows[0]?.y);
  assert.equal(plot.ticks[0]?.text, "0%");
  assert.equal(returnLabel("0.0000000012300"), "+0.0000000012300%");
  assert.equal(returnLabel("+1.00"), "+1.00%");
  assert.equal(returnLabel("-9.50"), "-9.50%");
  assert.equal(returnLabel("0"), "0%");
});

test("cursor moves between available dates without inventing a record on gap days", () => {
  const plot = curvePlot(curve);
  assert.equal(locateDay(plot, 0).previous, undefined);
  assert.equal(locateDay(plot, 0).next, plot.peak);
  const gap = locateDay(plot, 4);
  assert.equal(gap.exact, undefined);
  assert.equal(gap.previous, plot.peak);
  assert.equal(gap.nearest, plot.trough);
  assert.equal(gap.next, plot.trough);
  assert.equal(locateDay(plot, 5).next, plot.recovery);
  assert.equal(locateDay(plot, 20).next, undefined);
  assert.equal(locateDay(plot, 20).exact, plot.recovery);
});

test("long ratios retain full readings behind marked approximations and tiny losses never look flat", () => {
  const value = `66.${"6".repeat(77)}7`;
  assert.deepEqual(metricLabel("回撤", value), {
    compact: "约 66.67%",
    full: `${value}%`,
  });
  assert.equal(
    metricLabel("净值收益率", "-0.000000000123456789").compact,
    "约 -1.23e-10%"
  );
  assert.equal(metricLabel("净值收益率", "1e-20").compact, "+1e-20%");
  assert.equal(metricLabel("原始净值指数", "1.5000000000000").compact, "1.5");
});

test("zero drawdown and unrecovered declines retain different markers and valid geometry", () => {
  const plot = curvePlot(flat);
  assert.deepEqual(plot.ticks, [{ y: 50, text: "0%" }]);
  assert.ok(plot.rows.every(({ y, initial }) => y === 50 && !initial));
  assert.equal(plot.trough, undefined);
  assert.doesNotMatch(plot.line, invalidGeometry);
  assert.ok(curve.drawdown);
  const open = {
    ...curve,
    points: curve.points.slice(0, -1),
    drawdown: { ...curve.drawdown, recovery: null },
  };
  assert.ok(reviewCurvesSchema.safeParse([open]).success);
  const decline = curvePlot(open);
  assert.equal(decline.recovery, undefined);
  assert.equal(decline.trough?.x, 100);
  for (const invalid of [
    { ...curve, points: curve.points.slice(0, 1) },
    { ...curve, points: [...curve.points].reverse() },
    { ...curve, maxDrawdownPct: "50" },
    { ...curve, drawdown: { ...curve.drawdown, trough: "2026-11-04" } },
  ]) {
    assert.equal(reviewCurvesSchema.safeParse([invalid]).success, false);
  }
});

test("all five follow-ups keep the chat month and exact original account, with no series in the request", () => {
  assert.equal(
    historyLabel(historyMonth, previous.review),
    "收益曲线与最大回撤"
  );
  const target = curveTarget(previous, historyMonth, false);
  assert.ok(target);
  const sent: string[] = [];
  const action = bindReviewAction(target, (turn, after) => {
    assert.equal(after, previous.id);
    assert.equal(turn.historyMonth, historyMonth);
    assert.equal(turn.local, true);
    sent.push(turn.question);
    const result = chatPayload([previous, { ...turn, id: randomUUID() }]);
    assert.deepEqual(JSON.parse(result.body), {
      local: true,
      historyMonth,
      review: previous.review,
      messages: [{ role: "user", content: turn.question }],
    });
  });
  assert.ok(action);
  assert.equal(action.messageId, `${previous.id}-answer`);
  for (const topic of drawdownTopics) {
    action.ask({ account: 1, topic });
  }
  action.ask({ account: 1, date: "2026-11-05", topic: "收益归因" });
  action.ask({ account: 3, date: "2026-11-02", topic: "交易流水" });
  assert.deepEqual(sent, [
    "账户1 回撤期间的收益归因",
    "账户1 回撤期间的交易流水",
    "账户1 谷底当天的盈亏日历",
    "账户1 2026-11-05 的收益归因",
    "账户3 2026-11-02 的交易流水",
  ]);
});

test("holdings, stale or busy messages, baseline, unknown dates, missing accounts and zero drawdown cannot submit inappropriate prompts", () => {
  assert.equal(curveTarget(undefined, historyMonth, false), null);
  assert.equal(curveTarget(previous, null, false), null);
  assert.equal(curveTarget(previous, "2026-11", false), null);
  assert.equal(curveTarget(previous, historyMonth, true), null);
  assert.equal(
    curveTarget({ ...previous, answer: null }, historyMonth, false),
    null
  );
  assert.equal(
    curveTarget({ ...previous, curves: undefined }, historyMonth, false),
    null
  );
  assert.equal(
    curveTarget({ ...previous, holdingsOnly: true }, historyMonth, false),
    null
  );
  const target = curveTarget(previous, historyMonth, false);
  assert.ok(target);
  for (const topic of drawdownTopics) {
    assert.equal(target.request({ account: 3, topic }), null);
    assert.equal(target.request({ account: 2, topic }), null);
  }
  for (const date of ["2026-10-31", "2026-11-04", "2026-12-03"]) {
    assert.equal(target.request({ account: 1, date, topic: "交易流水" }), null);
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
