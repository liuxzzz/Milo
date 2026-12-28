import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type ChatResponse,
  chatRequestSchema,
  chatResponseSchema,
  type StoredThsMonth,
  type ThsHistoryAccount,
  thsMonthSchema,
} from "@milo/contracts";
import { localReview } from "./local-review.js";

const today = "2026-12-16";
const start = "2026-10-01";
const reference = "2026-09-30";
const peak = "2026-10-27";
const octoberClose = "2026-10-30";
const trough = "2026-11-03";
const novemberClose = "2026-11-30";
const recovery = "2026-12-09";
const query = "最近三个月的收益曲线";
const maximum = "账户1最大回撤是多少";
const attribution = "账户1 回撤期间的收益归因";
const trades = "账户1 回撤期间的交易流水";
const calendar = "账户1 谷底当天的盈亏日历";
const daily = "账户1 2026-11-03 的收益归因";
const fees = "L1 的费用";
const back = "返回曲线";
const hidden = /private-|同名模拟账户/u;
const details =
  /青山工业|000101|6\.25|2\.37|#\d+-\d+|(?:20|25|30)(?:\.0+)?\s*[%％]/u;
const listed = /^- L[1-9]\d*\b/u;
const never = () => assert.fail("curve accessed a non-ledger tool");

type Observation = [date: string, index: string, profit: number];
function book(
  id: "A" | "B",
  opening: [string, string],
  ...rows: Observation[]
): ThsHistoryAccount {
  const externalId = `manual_id:private-${id}`;
  const security = { symbol: "000101", name: "青山工业" };
  const instrument = (profit: string) => ({
    ...security,
    market: "SZ",
    type: "stock",
    profit,
  });
  const total = String(rows.reduce((sum, [, , n]) => sum + n, 0));
  const dailyRows = rows.map(([date, netValue, n]) => ({
    date,
    netValue,
    profit: String(n),
    asset: null,
    netAsset: null,
  }));
  return {
    externalId,
    name: "同名模拟账户",
    kind: "stock",
    currency: "CNY",
    sourceAsOf: null,
    cash: null,
    cleared: [],
    profit: total,
    openingNav: { date: opening[0], netValue: opening[1] },
    daily: dailyRows,
    attribution: {
      total,
      items: [instrument(total)],
      days: dailyRows.map(({ date, profit }) => ({
        date,
        profit,
        items: [instrument(profit)],
      })),
    },
    transactions: rows.map(([date]) => ({
      ...security,
      date,
      operation: "买入",
      price: "10",
      quantity: id === "A" ? "921" : "862",
      amount: id === "A" ? "-9210" : "-8620",
      fee: id === "A" && date === trough ? "6.25" : "2.37",
      cost: null,
      note: externalId,
    })),
  };
}

function month(
  through: string,
  ...accounts: ThsHistoryAccount[]
): StoredThsMonth {
  return {
    ...thsMonthSchema.parse({ month: through.slice(0, 7), through, accounts }),
    revision: randomUUID(),
    importedAt: `${through}T09:00:00.000Z`,
  };
}

// In November the source account order reverses and A is rebased. Its raw
// NAV is 0.9 at the trough, equivalent to 90 on the initial scale.
const october = month(
  "2026-10-31",
  book("A", [reference, "100"], [peak, "120", 20], [octoberClose, "108", -12]),
  book("B", [reference, "100"], [peak, "90", -10], [octoberClose, "85", -5])
);
const november = month(
  novemberClose,
  book(
    "B",
    [octoberClose, "85"],
    ["2026-11-02", "80", -5],
    [trough, "82", 2],
    ["2026-11-04", "87", 5],
    [novemberClose, "94", 7]
  ),
  book(
    "A",
    [octoberClose, "1.08"],
    ["2026-11-02", "1.02", -6],
    [trough, "0.9", -12],
    [novemberClose, "1.15", 25]
  )
);
const december = month(
  today,
  book("A", [novemberClose, "115"], [recovery, "120", 5], [today, "130", 10]),
  book("B", [novemberClose, "94"], [today, "99", 5])
);
const history = [october, november, december];
const range = { start, end: today, versions: history.map((m) => m.revision) };
const decline = {
  start: "2026-10-28",
  end: trough,
  versions: [october.revision, november.revision],
};

async function ask(content: string, prior?: ChatResponse, months = history) {
  const request = chatRequestSchema.parse({
    local: true,
    historyMonth: december.month,
    review: prior?.review,
    messages: [{ role: "user", content }],
  });
  const answer = chatResponseSchema.parse(
    await localReview(
      request,
      {
        history: async (key) => months.find((m) => m.month === key) ?? null,
        historyRange: async (first, last) =>
          months.filter((m) => m.month >= first && m.month <= last),
        journal: never,
        snapshots: never,
        positionSnapshots: never,
        plan: never,
      },
      new AbortController().signal,
      today
    )
  );
  assert.doesNotMatch(JSON.stringify(answer), hidden);
  return answer;
}

function scope({ text, review }: ChatResponse) {
  assert.ok(review?.kind === "ths", text);
  assert.equal(review.month, december.month);
  assert.equal(review.revision, december.revision);
  return review;
}

function curves(answer: ChatResponse, accounts: number[]) {
  const review = scope(answer);
  assert.equal(review.view, "curve", answer.text);
  assert.deepEqual(review.curve, { ...range, accounts });
  assert.ok(answer.curves, answer.text);
  assert.deepEqual(
    answer.curves.map((row) => row.account),
    accounts
  );
  return answer.curves;
}

function noData(answer: ChatResponse) {
  assert.equal(answer.curves, undefined, answer.text);
  assert.equal(answer.calendars, undefined, answer.text);
  assert.equal(answer.charts, undefined, answer.text);
  assert.doesNotMatch(answer.text, details);
}

test("a three-month NAV curve preserves account identity and the original range through a maximum drawdown follow-up", async () => {
  const page = await ask(query);
  const [a, b] = curves(page, [1, 2]);
  assert.ok(a && b);
  assert.equal(a.maxDrawdownPct, "25");
  assert.deepEqual(a.drawdown, { peak, trough, recovery });
  assert.deepEqual(
    a.points.map((p) => p.returnPct),
    ["0", "20", "8", "2", "-10", "15", "20", "30"]
  );
  assert.equal(a.points[0]?.date, reference);
  assert.equal(a.points.find((p) => p.date === trough)?.netValue, "0.9");
  assert.equal(b.maxDrawdownPct, "20");
  assert.deepEqual(b.drawdown, {
    peak: reference,
    trough: "2026-11-02",
    recovery: null,
  });
  assert.equal(b.points.at(-1)?.returnPct, "-1");
  const focused = await ask(maximum, page);
  assert.deepEqual(curves(focused, [1]), [a]);
});

test("drawdown drill-down includes the trough but excludes the peak and recovery, with a return from the original trade", async () => {
  const page = await ask(query);
  const report = await ask(attribution, page);
  const list = await ask(trades, page);
  const detail = await ask(fees, list);
  for (const result of [report, list, detail]) {
    const review = scope(result);
    assert.equal(review.account, 1);
    assert.deepEqual(review.period, decline);
    assert.equal(review.curveOrigin?.account, 1);
    assert.deepEqual(review.curveOrigin?.source.versions, range.versions);
  }
  assert.deepEqual(
    report.charts?.map((chart) => chart.items.map((item) => item.amount)),
    [["-30"]]
  );
  assert.deepEqual(scope(list).windowRows?.choices, [1, 2, 3]);
  const lines = list.text.split("\n").filter((line) => listed.test(line));
  assert.equal(lines.length, 3, list.text);
  assert.deepEqual(
    lines.map((line) =>
      [trough, "2026-11-02", octoberClose].find((day) => line.includes(day))
    ),
    [trough, "2026-11-02", octoberClose],
    list.text
  );
  for (const word of [trough, "6.25", "#2-2", "已隐藏"]) {
    assert.ok(detail.text.includes(word), detail.text);
  }
  assert.ok(!detail.text.includes("2.37"), detail.text);
  const restored = await ask(back, detail);
  assert.deepEqual(curves(restored, [1]), page.curves?.slice(0, 1));
});

test("a peak at the pre-range observation starts attribution on the first included date", async () => {
  const page = await ask(query);
  const result = await ask("账户2 回撤期间的收益归因", page);
  assert.equal(scope(result).account, 2);
  assert.deepEqual(scope(result).period, {
    ...decline,
    start,
    end: "2026-11-02",
  });
  assert.deepEqual(
    result.charts?.map((c) => c.items.map((i) => i.amount)),
    [["-20"]]
  );
});

test("a trough opens its actual monthly calendar, and a point selects a single daily attribution", async () => {
  const page = await ask(query);
  const answer = await ask(calendar, page);
  const review = scope(answer);
  assert.equal(review.calendar?.month, november.month);
  assert.equal(review.calendar?.revision, november.revision);
  assert.deepEqual(review.calendar?.accounts, [1]);
  const card = answer.calendars?.[0];
  assert.ok(card && "selectedDate" in card, answer.text);
  assert.equal(card.selectedDate, trough);
  assert.equal(card.days.find((row) => row.date === trough)?.profit, "-12");
  const point = await ask(daily, page);
  assert.equal(scope(point).account, 1);
  assert.deepEqual(scope(point).period, {
    start: trough,
    end: trough,
    versions: [november.revision],
  });
  assert.deepEqual(
    point.charts?.map((c) => c.items.map((i) => i.amount)),
    [["-12"]]
  );
  assert.deepEqual(
    curves(await ask(back, answer), [1]),
    page.curves?.slice(0, 1)
  );
});

test("a missing month blocks a partial curve, and an incompatible book never inherits another account's points", async () => {
  const missing = await ask(query, undefined, [october, december]);
  noData(missing);
  assert.ok(
    missing.text.includes("2026-11") && missing.text.includes("同步"),
    missing.text
  );
  const [b, a] = november.accounts;
  assert.ok(a && b);
  const changed = month(novemberClose, { ...b, currency: "USD" }, a);
  const months = [october, changed, december];
  const answer = await ask(query, undefined, months);
  assert.deepEqual(
    answer.curves?.map((row) => row.account),
    [1]
  );
  assert.ok(answer.text.includes("币种"), answer.text);
  noData(await ask("账户2 回撤期间的交易流水", answer, months));
  noData(await ask("账户2 2026-11-03 的收益归因", answer, months));
});

test("unknown accounts, non-visible days, security filters and unsupported metrics never broaden into analysis", async () => {
  const page = await ask(query);
  const invalid = [
    "回撤期间的交易流水",
    "账户99 谷底当天的盈亏日历",
    "账户1和账户2 回撤期间的收益归因",
    "账户1 2026-11-04 的收益归因",
    "账户1 2026-11-31 的交易流水",
    "账户1 回撤期间的青山工业交易流水",
    "账户1 2026-11-03 的未知证券收益归因",
    "账户1最大回撤和夏普比率是多少",
  ];
  const results = await Promise.all([
    ...invalid.map((q) => ask(q, page)),
    ask("最近三个月青山工业的收益曲线"),
    ask("最近三个月的收益曲线和年化收益率"),
  ]);
  for (const answer of results) {
    noData(answer);
  }
});

test("a revision change to any curve month invalidates follow-ups and restoration, even outside the drilled-down day", async () => {
  const page = await ask(query);
  const detail = await ask(fees, await ask(trades, page));
  const selected = await ask(daily, page);
  const replies = await Promise.all(
    history.flatMap((item) => {
      const months = history.map((m) =>
        m === item ? { ...m, revision: randomUUID() } : m
      );
      return [
        ...[maximum, attribution, trades, calendar, daily].map((q) =>
          ask(q, page, months)
        ),
        ask(back, detail, months),
        ask(back, selected, months),
      ];
    })
  );
  for (const reply of replies) {
    noData(reply);
    assert.ok(reply.text.includes("已更新"), reply.text);
    assert.equal(reply.review, undefined, reply.text);
  }
});

test("the original curve survives a trough calendar, same-day attribution and fee lookup", async () => {
  const page = await ask(query);
  const cal = await ask(calendar, page);
  const day = await ask("那天的收益归因", cal);
  assert.equal(scope(day).period?.start, trough, day.text);
  const list = await ask("那天的交易流水", day);
  const detail = await ask("L1 的手续费和备注", list);
  const direct = await ask("账户1 2026-11-03 的交易流水", cal);
  for (const step of [day, list, detail, direct]) {
    assert.equal(scope(step).curveOrigin?.account, 1, step.text);
  }
  const restored = await ask(back, detail);
  assert.deepEqual(curves(restored, [1]), page.curves?.slice(0, 1));
  const changed = [{ ...october, revision: randomUUID() }, november, december];
  const stale = await ask("那天的收益归因", cal, changed);
  noData(stale);
  assert.ok(stale.text.includes("已更新"), stale.text);
  assert.equal(stale.review, undefined);
});

test("drawdown conversation can move from timing to detractors to operations and back", async () => {
  const page = await ask("账户1最近三个月我的最大回撤是多少？");
  const timing = await ask("从哪天开始跌的？", page);
  assert.deepEqual(curves(timing, [1]), page.curves);
  assert.ok(timing.text.includes(octoberClose));
  const losses = await ask("期间主要是哪几只股票造成的？", timing);
  assert.equal(scope(losses).direction, "loss", losses.text);
  assert.equal(scope(losses).instrument, "stock");
  assert.deepEqual(scope(losses).period, decline);
  const list = await ask("我当时做了哪些操作？", losses);
  assert.deepEqual(scope(list).windowRows?.choices, [1, 2, 3], list.text);
  assert.deepEqual(
    scope(await ask("如果只看这段时间的交易呢？", list)).period,
    decline
  );
  const calendarDay = await ask("回撤谷底那天的收益归因", page);
  assert.equal(scope(calendarDay).period?.start, trough, calendarDay.text);
  const short = await ask("上个月呢？", page);
  assert.equal(scope(short).curve?.start, "2026-11-01", short.text);
  assert.equal(scope(short).curve?.end, novemberClose);
  const selected = await ask("所选月的收益曲线", page);
  assert.equal(scope(selected).curve?.start, "2026-12-01");
  assert.equal(scope(selected).curve?.end, today);
  const full = await ask("最近两个完整月的收益曲线", page);
  assert.equal(scope(full).curve?.start, start);
  assert.equal(scope(full).curve?.end, novemberClose);
});

test("timing follow-ups preserve the view and only allow a recorded recovery day", async () => {
  const page = await ask("账户1最近三个月的净值走势图");
  const original = curves(page, [1]);
  const timing = await Promise.all(
    [
      "多久才恢复？",
      "最大回撤发生在哪几天？",
      "什么时候跌到谷底？",
      "收复前高用了几天？",
    ].map((q) => ask(q, page))
  );
  for (const answer of timing) {
    assert.deepEqual(curves(answer, [1]), original);
    assert.ok(answer.text.includes(recovery));
  }
  const recovered = await ask("恢复日的收益归因", page);
  assert.equal(scope(recovered).period?.start, recovery, recovered.text);
  assert.equal(scope(recovered).period?.end, recovery);
  const unrecovered = await ask("账户2最近三个月的净值曲线");
  const unavailable = await ask("收复日的交易流水", unrecovered);
  noData(unavailable);
  assert.ok(unavailable.text.includes("尚未收复"), unavailable.text);
});

test("curve data is bound to the matching range and stays out of subsequent requests", async () => {
  const answer = await ask(query);
  const [a, b] = curves(answer, [1, 2]);
  assert.ok(a && b && a.drawdown);
  const [first, second] = a.points;
  assert.ok(first && second);
  for (const bad of [
    { ...answer, review: undefined },
    { ...answer, curves: [b, a] },
    { ...answer, curves: [{ ...a, account: 3 }] },
    { ...answer, curves: [{ ...a, start: "2026-10-02" }] },
    { ...answer, curves: [{ ...a, points: [first, first] }] },
    {
      ...answer,
      curves: [{ ...a, points: [first, { ...second, netValue: "0" }] }],
    },
    {
      ...answer,
      curves: [{ ...a, points: [{ ...first, returnPct: "Infinity" }, second] }],
    },
    {
      ...answer,
      curves: [{ ...a, drawdown: { ...a.drawdown, peak: trough } }],
    },
    { ...answer, curves: [{ ...a, maxDrawdownPct: "0" }] },
    { ...answer, curves: [{ ...a, drawdown: null }] },
    { ...answer, curves: [{ ...a, name: "private-key" }] },
  ]) {
    assert.equal(chatResponseSchema.safeParse(bad).success, false);
  }
  const request = {
    messages: [{ role: "user", content: maximum }],
    local: true,
    historyMonth: december.month,
    review: answer.review,
  };
  assert.ok(chatRequestSchema.safeParse(request).success);
  assert.equal(
    chatRequestSchema.safeParse({ ...request, curves: answer.curves }).success,
    false
  );
});

const byDay = "账户1 回撤期间的逐日归因";
const restoreDays = "返回回撤明细";

test("daily drawdown, same-day trades and fees round trip through one account across rebased months", async () => {
  const original = await ask(query);
  const answer = await ask(byDay, original);
  const report = answer.drawdownDays;
  assert.ok(report, answer.text);
  assert.equal(report.peak, peak);
  assert.equal(report.start, decline.start);
  assert.equal(report.trough, trough);
  assert.deepEqual(
    report.items.map(({ date, drawdownPct, drag }) => [
      date,
      drawdownPct,
      drag?.profit,
    ]),
    [
      [octoberClose, "10", "-12"],
      ["2026-11-02", "15", "-6"],
      [trough, "25", "-12"],
    ]
  );
  assert.ok(answer.text.includes("合计 **-30.00**"));
  assert.ok(
    answer.text.includes("单日最大亏损 -12.00（2026-10-30、2026-11-03）")
  );
  assert.deepEqual(scope(answer).curve, { ...range, accounts: [1] });
  const day = await ask(daily, answer);
  const list = await ask("那天的交易流水", day);
  const detail = await ask(fees, list);
  for (const step of [day, list, detail]) {
    const current = scope(step);
    assert.deepEqual(current.period, {
      start: trough,
      end: trough,
      versions: [november.revision],
    });
    assert.deepEqual(current.curveOrigin, {
      account: 1,
      source: scope(answer).curve,
      drawdownPage: scope(answer).drawdownPage,
    });
  }
  assert.ok(
    detail.text.includes("6.25") && detail.text.includes("#2-2"),
    detail.text
  );
  const restored = await ask(restoreDays, detail);
  assert.deepEqual(restored.drawdownDays, report);
  assert.deepEqual(
    curves(await ask(back, restored), [1]),
    original.curves?.slice(0, 1)
  );
  const whole = await ask(attribution, answer);
  assert.deepEqual(scope(whole).period, decline);
  assert.equal(scope(whole).curveOrigin?.drawdownPage, undefined);
});

function followUps(prior: ChatResponse, questions: string[]) {
  return Promise.all(questions.map((question) => ask(question, prior)));
}

test("daily loss questions use only the chosen curve and leave calendar and timing queries intact", async () => {
  const full = await ask(query);
  const page = await ask(maximum, full);
  const direct = await ask("账户1最近三个月的回撤期间逐日归因");
  assert.ok(direct.drawdownDays, direct.text);
  for (const reply of await followUps(page, [
    "逐日归因",
    "最大回撤期间哪天亏得最多？",
    "这期间每天哪些品种拖累最大",
    "回撤期间每天的亏损和盈利",
    "按天看回撤",
    "这段时间最亏的一天",
    "回撤期间哪一天亏损最多",
  ])) {
    assert.deepEqual(reply.drawdownDays, direct.drawdownDays, reply.text);
  }
  const cal = await ask("11月盈亏日历", direct);
  assert.equal(scope(cal).calendar?.month, november.month);
  assert.equal(cal.drawdownDays, undefined);
  const troughCalendar = await ask(calendar, page);
  const worst = await ask("哪天亏得最多", troughCalendar);
  assert.equal(scope(worst).calendar?.focus, "worst", worst.text);
  assert.equal(worst.drawdownDays, undefined);
  for (const reply of await followUps(full, [
    "回撤期间的逐日归因",
    "账户1 回撤期间每天的未知品种归因",
    "账户1 逐日回撤的年化收益率",
    "账户1 回撤期间逐日股票归因",
    "账户1和账户2 回撤期间逐日归因",
  ])) {
    assert.equal(reply.drawdownDays, undefined, reply.text);
    noData(reply);
  }
  for (const reply of await followUps(direct, [
    "账户2 2026-11-03 的收益归因",
    "2026-10-27 的交易流水",
    "2026-11-30 的收益归因",
  ])) {
    noData(reply);
  }
  const rising = await ask("账户1 所选月回撤逐日归因");
  assert.ok(rising.text.includes("没有发生回撤"), rising.text);
});

test("day pages keep transaction-only dates and omit unreconciled leaders, even across direct jumps", async () => {
  const a = book(
    "A",
    [novemberClose, "100"],
    ...Array.from(
      { length: 7 },
      (_, i): Observation => [`2026-12-0${i + 2}`, String(99 - i), -1]
    )
  );
  const [transaction] = a.transactions;
  const [conflict, second, third] = a.attribution?.days ?? [];
  const item = second?.items?.[0];
  const unsafe = third?.items?.[0];
  assert.ok(transaction && conflict && item && unsafe);
  a.transactions.push({ ...transaction, date: "2026-12-01" });
  conflict.profit = "-2";
  item.name = "private-A";
  unsafe.name = "<>**";
  unsafe.symbol = "[]";
  const current = { ...month(today, a), revision: december.revision };
  const lookup = (q: string, prior?: ChatResponse) => ask(q, prior, [current]);
  const first = await lookup("账户1所选月回撤逐日归因");
  const card = first.drawdownDays;
  assert.ok(card, first.text);
  assert.equal(card.count, 8);
  assert.equal(card.items.length, 6);
  assert.deepEqual(card.items[0], {
    date: "2026-12-01",
    profit: null,
    drawdownPct: null,
    entries: 1,
    status: "incomplete",
  });
  assert.equal(card.items[1]?.status, "mismatch");
  assert.equal(card.items[1]?.drag, undefined);
  assert.ok(card.items[2]?.drag?.label.includes("已隐藏"));
  assert.equal(card.items[3]?.drag?.label, "未提供");
  const only = await lookup("2026-12-01 的交易流水", first);
  assert.deepEqual(scope(only).windowRows?.choices, [1]);
  assert.deepEqual((await lookup(restoreDays, only)).drawdownDays, card);
  const last = await lookup("下一页", first);
  assert.equal(last.drawdownDays?.offset, 6, last.text);
  assert.deepEqual(scope(last).drawdownPage?.dates, [
    "2026-12-07",
    "2026-12-08",
  ]);
  const jump = await lookup("2026-12-08 的收益归因", first);
  assert.deepEqual(
    (await lookup(restoreDays, jump)).drawdownDays,
    last.drawdownDays
  );
  assert.deepEqual((await lookup("上一页", last)).drawdownDays, card);
  assert.ok((await lookup("下一页", last)).text.includes("最后一页"));
});

test("rebuild day references from the original curve and invalidate all follow-ups when another month changes", async () => {
  const page = await ask(byDay, await ask(query));
  const day = await ask(daily, page);
  const fake = {
    ...page,
    review: {
      ...scope(page),
      drawdownPage: { offset: 0, dates: [peak, trough] },
    },
  };
  for (const reply of await followUps(fake, [daily, "下一页"])) {
    assert.ok(reply.text.includes("不一致"), reply.text);
    assert.equal(reply.review, undefined);
    noData(reply);
  }
  const changed = [{ ...october, revision: randomUUID() }, november, december];
  for (const reply of await Promise.all([
    ask(daily, page, changed),
    ask("下一页", page, changed),
    ask("那天的交易流水", day, changed),
    ask(restoreDays, day, changed),
  ])) {
    noData(reply);
    assert.ok(reply.text.includes("已更新"), reply.text);
    assert.equal(reply.drawdownDays, undefined);
    assert.equal(reply.review, undefined);
  }
});

// December C reserves #1. The original curve lists A then B, but its
// November-only calendar and single-day directory list B then A.
const selected = month(today, {
  ...book("A", [novemberClose, "100"], [today, "105", 5]),
  externalId: "manual_id:private-C",
});
const reordered = [october, november, selected];

test("a curve follow-up cannot reuse a changed account number from a shorter period or calendar", async () => {
  const lookup = (q: string, prior?: ChatResponse) => ask(q, prior, reordered);
  const original = await lookup("10月到11月的收益曲线");
  const [a, b] = original.curves ?? [];
  assert.ok(a && b, original.text);
  assert.deepEqual([a.account, b.account], [2, 3]);
  assert.deepEqual([a.maxDrawdownPct, b.maxDrawdownPct], ["25", "20"]);
  const day = await lookup("账户2 谷底当天的收益归因", original);
  const cal = await lookup("账户2 谷底当天的盈亏日历", original);
  await Promise.all(
    [day, cal].map(async (prior) => {
      assert.ok(prior.review?.kind === "ths", prior.text);
      assert.equal(prior.review.account, 3);
      assert.equal(prior.review.curveOrigin?.account, 2);
      const questions = [
        "账户3 回撤期间的交易流水",
        "账户3 最大回撤",
        "账户2 回撤期间的逐日归因",
      ];
      const replies = await Promise.all(
        questions.map((question) => lookup(question, prior))
      );
      for (const blocked of replies) {
        noData(blocked);
        assert.equal(blocked.drawdownDays, undefined);
        assert.ok(blocked.text.includes("序号发生变化"), blocked.text);
        assert.deepEqual(blocked.review, prior.review);
      }
      const [blocked] = replies;
      assert.ok(blocked);
      const relativeMaximum = await lookup("这个账户的最大回撤", blocked);
      assert.deepEqual(relativeMaximum.curves, [a], relativeMaximum.text);
      const restored = await lookup(back, blocked);
      assert.deepEqual(restored.curves, [a], restored.text);
      const same = await lookup("这个账户 回撤期间的交易流水", blocked);
      assert.ok(
        same.text.includes("921") && !same.text.includes("862"),
        same.text
      );
      assert.deepEqual((await lookup(back, same)).curves, [a]);
    })
  );
});

test("unambiguous numbers from a shortened calendar still reopen the correct account", async () => {
  const original = await ask(query);
  const cal = await ask(calendar, original);
  const rows = await ask(trades, cal);
  assert.ok(rows.text.includes("921") && !rows.text.includes("862"), rows.text);
  assert.deepEqual(scope(rows).period, decline);
  assert.deepEqual(
    (await ask(back, rows)).curves,
    original.curves?.slice(0, 1)
  );
  const other = await ask("账户2 最大回撤", cal);
  assert.deepEqual(other.curves, original.curves?.slice(1));
});

test("a drawdown starting on a day with trades but no profit keeps the gap and points to observed days", async () => {
  const first = book("A", [reference, "100"], [octoberClose, "120", 20]);
  const [row] = first.transactions;
  assert.ok(row);
  first.transactions.push({ ...row, date: october.through });
  const next = book(
    "A",
    [octoberClose, "1.20"],
    ["2026-11-02", "1.05", -15],
    [trough, "0.90", -15],
    [novemberClose, "1.20", 30]
  );
  const months = [
    month(october.through, first),
    month(novemberClose, next),
    december,
  ];
  const lookup = (q: string, prior?: ChatResponse) => ask(q, prior, months);
  const initial = await lookup("10月到11月的收益曲线");
  const result = await lookup(attribution, initial);
  assert.equal(result.charts, undefined);
  assert.ok(result.text.includes("2026-10-31 没有盈亏记录"), result.text);
  assert.ok(result.text.includes("回撤期间的逐日归因"), result.text);
  assert.equal(scope(result).period?.start, october.through);
  assert.equal(scope(result).period?.end, trough);
  const reply = await lookup("回撤期间的逐日归因", result);
  const card = reply.drawdownDays;
  assert.ok(card, reply.text);
  assert.ok(
    reply.text.includes("已知 2 天账户盈亏合计 **-30.00**"),
    reply.text
  );
  assert.equal(card.count, 3);
  const [only] = card.items;
  assert.ok(only);
  assert.equal(only.date, october.through);
  assert.equal(only.entries, 1);
  assert.equal(only.profit, null);
  assert.equal(only.drawdownPct, null);
  assert.equal(only.drag, undefined);
  const tradesOnly = await lookup("2026-10-31 的交易流水", reply);
  assert.ok(tradesOnly.text.includes("数量 921"), tradesOnly.text);
  assert.deepEqual((await lookup(restoreDays, tradesOnly)).drawdownDays, card);
});
