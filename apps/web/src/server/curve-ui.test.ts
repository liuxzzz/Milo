import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  conversationTurnSchema,
  drawdownPageSize,
  type ReviewDrawdownDays,
  reviewCurvesSchema,
} from "@milo/contracts";
import {
  bindCurveAction,
  type Curve,
  curvePlot,
  curveTarget,
  drawdownPage,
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

test("curve follow-ups keep the chat month and exact original account, with no series in the request", () => {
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
    "账户1 回撤期间的逐日归因",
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

const version = randomUUID();
const source = {
  start: curve.start,
  end: curve.end,
  versions: [version],
  accounts: [1],
};
const scope = {
  kind: "ths",
  month: historyMonth,
  revision: randomUUID(),
  view: "curve",
  curve: source,
  account: 1,
} as const;
const recorded = ["03", "04", "05", "06", "09", "10", "15"].map(
  (d) => `2026-11-${d}`
);

function days(offset = 0): ReviewDrawdownDays {
  return {
    account: 1,
    peak: "2026-11-02",
    start: "2026-11-03",
    trough: "2026-11-15",
    currency: "CNY",
    offset,
    count: recorded.length,
    items: recorded
      .slice(offset, offset + drawdownPageSize)
      .map((date, index) => {
        if (index === 1) {
          return {
            date,
            profit: null,
            drawdownPct: null,
            entries: 1,
            status: "incomplete",
          };
        }
        if (index === 2) {
          return {
            date,
            profit: "0",
            drawdownPct: "1",
            entries: 0,
            status: "mismatch",
          };
        }
        return {
          date,
          profit: "-9.01",
          drawdownPct: offset ? "5.02" : "0.5",
          entries: 3,
          status: "matched",
          drag: { label: "合成甲", profit: "-5.005", ties: 2 },
          gain: { label: "合成乙", profit: "1", ties: 1 },
        };
      }),
  };
}

function pageTurn(offset = 0) {
  const report = days(offset);
  return conversationTurnSchema.parse({
    id: randomUUID(),
    historyMonth,
    local: true,
    question: "账户1 回撤期间的逐日归因",
    answer: "按日复核",
    drawdownDays: report,
    review: {
      ...scope,
      drawdownPage: { offset, dates: report.items.map((item) => item.date) },
    },
  });
}

test("drawdown navigation is limited to the active page's dates, original curve account and available pages", () => {
  const first = pageTurn();
  assert.equal(historyLabel(historyMonth, first.review), "回撤逐日归因");
  assert.deepEqual(drawdownPage(days()), {
    back: false,
    more: true,
    range: "第 1–6 天，共 7 天",
  });
  const calls: string[] = [];
  const action = bindCurveAction(
    first,
    historyMonth,
    false,
    (request, after) => {
      assert.equal(after, first.id);
      calls.push(request.question);
      const { body } = chatPayload([
        previous,
        first,
        { ...request, id: randomUUID() },
      ]);
      assert.deepEqual(JSON.parse(body), {
        local: true,
        historyMonth,
        review: first.review,
        messages: [{ role: "user", content: request.question }],
      });
    }
  );
  assert.ok(action);
  assert.equal(action.messageId, `${first.id}-answer`);
  assert.equal(action.returnToDays, undefined);
  action.ask({ account: 1, date: "2026-11-03", topic: "收益归因" });
  action.ask({ account: 1, date: "2026-11-04", topic: "交易流水" });
  action.ask({ account: 2, date: "2026-11-03", topic: "收益归因" });
  action.ask({ account: 1, topic: "回撤期间的逐日归因" });
  for (const date of ["2026-11-02", "2026-11-07", "2026-11-15"]) {
    action.ask({ account: 1, date, topic: "交易流水" });
  }
  action.ask("上一页");
  action.ask("下一页");
  action.ask("返回曲线");
  action.ask("返回回撤明细");
  assert.deepEqual(calls, [
    "账户1 2026-11-03 的收益归因",
    "账户1 2026-11-04 的交易流水",
    "下一页",
    "返回曲线",
  ]);
  const last = pageTurn(drawdownPageSize);
  assert.deepEqual(drawdownPage(days(drawdownPageSize)), {
    back: true,
    more: false,
    range: "第 7 天，共 7 天",
  });
  const target = curveTarget(last, historyMonth, false);
  assert.ok(target);
  assert.equal(target.request("上一页")?.question, "上一页");
  assert.equal(target.request("下一页"), null);
  assert.equal(target.request("返回曲线")?.question, "返回曲线");
  assert.equal(
    target.request({ account: 1, date: "2026-11-03", topic: "交易流水" }),
    null
  );
  assert.equal(
    target.request({ account: 1, date: "2026-11-15", topic: "收益归因" })
      ?.question,
    "账户1 2026-11-15 的收益归因"
  );
});

test("historical, mixed or unbound drawdown pages are read-only and never become holdings context", () => {
  const first = pageTurn();
  const report = days();
  assert.equal(curveTarget(first, null, false), null);
  assert.equal(curveTarget(first, curve.start.slice(0, 7), false), null);
  assert.equal(curveTarget(first, historyMonth, true), null);
  for (const patch of [
    { answer: null },
    { local: undefined },
    { holdingsOnly: true as const },
    { allocation: true as const },
    { review: undefined },
    { review: scope },
    { drawdownDays: undefined },
    { drawdownDays: { ...report, account: 3 } },
    { drawdownDays: { ...report, offset: drawdownPageSize } },
    { drawdownDays: { ...report, items: report.items.slice().reverse() } },
  ]) {
    assert.equal(
      curveTarget({ ...first, ...patch }, historyMonth, false),
      null
    );
  }
  const { body } = chatPayload([
    first,
    { id: randomUUID(), holdingsOnly: true, question: "持仓", answer: null },
  ]);
  assert.deepEqual(JSON.parse(body), {
    holdingsOnly: true,
    messages: [{ role: "user", content: "持仓" }],
  });
});

test("a day drill-down can return to its exact drawdown page even after the daily directory renumbers accounts", () => {
  const origin = {
    source,
    account: 1,
    drawdownPage: { offset: 6, dates: ["2026-11-15"] },
  };
  for (const trades of [false, true]) {
    const detail = conversationTurnSchema.parse({
      id: randomUUID(),
      historyMonth,
      local: true,
      question: trades
        ? "账户1 2026-11-15 的交易流水"
        : "账户1 2026-11-15 的收益归因",
      answer: "当日记录",
      review: {
        kind: "ths",
        month: historyMonth,
        revision: scope.revision,
        view: "contribution",
        account: 2,
        period: { start: "2026-11-15", end: "2026-11-15", versions: [version] },
        curveOrigin: origin,
        ...(trades && {
          windowRows: { kind: "trades", offset: 0, choices: [1] },
        }),
      },
    });
    const sent: string[] = [];
    const action = bindCurveAction(
      detail,
      historyMonth,
      false,
      (request, after) => {
        assert.equal(after, detail.id);
        sent.push(request.question);
        const { body } = chatPayload([
          detail,
          { ...request, id: randomUUID() },
        ]);
        assert.deepEqual(JSON.parse(body).review.curveOrigin, origin);
      }
    );
    assert.ok(action?.returnToDays);
    action.returnToDays();
    action.ask("返回曲线");
    action.ask("下一页");
    action.ask({ account: 2, date: "2026-11-15", topic: "交易流水" });
    assert.deepEqual(sent, ["返回回撤明细"]);
    assert.equal(
      bindCurveAction(detail, historyMonth, true, assert.fail),
      undefined
    );
    assert.equal(bindCurveAction(detail, null, false, assert.fail), undefined);
    assert.ok(detail.review?.kind === "ths");
    const plain = {
      ...detail,
      review: { ...detail.review, curveOrigin: { source, account: 1 } },
    };
    assert.equal(curveTarget(plain, historyMonth, false), null);
  }
});
