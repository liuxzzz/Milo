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
const date = "2026-11-03";
const query = "11月的盈亏日历";
const attribution = "账户1 2026-11-03 的收益归因";
const trades = "账户1 2026-11-03 的交易流水";
const fees = "L1 的费用";
const hidden = /private-|模拟同名账户/u;
const details =
  /000101(?!\d)|青山工业|41\.75|212\.34|73\.78|84\.28|6\.25|#\d+-\d+|\bL\d+\b/u;
const never = () => assert.fail("calendar requested an unrelated tool");

function book(
  id: string,
  when: string,
  profit: string,
  quantity: number
): ThsHistoryAccount {
  const security = { symbol: "000101", name: "青山工业" };
  const items = [{ ...security, market: "SZ", type: "stock", profit }];
  const externalId = `manual_id:private-${id}`;
  return {
    externalId,
    name: "模拟同名账户",
    kind: "stock",
    currency: "CNY",
    sourceAsOf: null,
    cash: null,
    cleared: [],
    profit,
    transactions: [
      {
        ...security,
        date: when,
        operation: "买入",
        price: "10",
        quantity: String(quantity),
        amount: String(-quantity * 10),
        fee: id === "A" ? "6.25" : "2.37",
        cost: null,
        note: externalId,
      },
    ],
    daily: [
      { date: when, profit, asset: null, netAsset: null, netValue: null },
    ],
    attribution: {
      total: profit,
      items,
      days: [{ date: when, profit, items }],
    },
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

// A and B share both account and security names. In November, A is source
// account 3, C and D have since disappeared from the selected directory.
const a = book("A", date, "41.75", 931);
const [trade] = a.transactions;
assert.ok(trade);
a.transactions.push({
  ...trade,
  date: "2026-11-04",
  operation: "卖出",
  amount: "9310",
  fee: "8.38",
});
const november = month(
  "2026-11-30",
  book("C", date, "73.78", 933),
  book("B", date, "-212.34", 932),
  a,
  book("D", date, "-84.28", 934)
);
const december = month(
  today,
  book("A", today, "5123", 941),
  book("B", today, "-5842", 942)
);
const history = [november, december];

async function ask(content: string, prior?: ChatResponse, months = history) {
  const request = chatRequestSchema.parse({
    local: true,
    historyMonth: december.month,
    review: prior?.review,
    messages: [{ role: "user", content }],
  });
  const result = chatResponseSchema.parse(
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
  assert.doesNotMatch(JSON.stringify(result), hidden);
  return result;
}

function scope({ review, text }: ChatResponse) {
  assert.ok(review?.kind === "ths", text);
  assert.equal(review.month, december.month);
  assert.equal(review.revision, december.revision);
  return review;
}

function cards(answer: ChatResponse, accounts: number[]) {
  const review = scope(answer);
  assert.equal(review.view, "calendar");
  assert.equal(review.calendar?.month, november.month);
  assert.equal(review.calendar?.revision, november.revision);
  assert.deepEqual(review.calendar?.accounts, accounts);
  assert.ok(answer.calendars, answer.text);
  assert.deepEqual(
    answer.calendars.map((card) => card.account),
    accounts
  );
  for (const card of answer.calendars) {
    assert.equal(card.month, november.month);
    assert.equal(card.through, november.through);
    assert.equal(card.kind, "stock");
    assert.equal(card.currency, "CNY");
  }
  assert.equal(review.period, undefined);
  assert.equal(review.symbol, undefined);
  return answer.calendars;
}

function noData(result: ChatResponse) {
  assert.equal(result.calendars, undefined, result.text);
  assert.equal(result.charts, undefined, result.text);
  assert.doesNotMatch(result.text, details);
}

test("a different calendar month uses selected account numbers and appends historical accounts in source order", async () => {
  const answer = await ask(query);
  const first = cards(answer, [1, 2]);
  assert.deepEqual(first[0]?.days, [
    {
      date,
      profit: "41.75",
      calendarProfit: "41.75",
      entries: 1,
      status: "matched",
    },
    {
      date: "2026-11-04",
      profit: null,
      calendarProfit: null,
      entries: 1,
      status: "incomplete",
    },
  ]);
  assert.equal(first[1]?.days[0]?.profit, "-212.34");
  assert.ok(answer.text.includes("下一页"), answer.text);
  const next = await ask("下一页", answer);
  assert.deepEqual(
    cards(next, [3, 4]).map((c) => c.days[0]?.profit),
    ["73.78", "-84.28"]
  );
  const back = await ask("上一页", next);
  assert.deepEqual(cards(back, [1, 2]), first);
  const old = await ask("账户3 2026-11-03 的收益归因", next);
  assert.equal(scope(old).account, 3);
  assert.deepEqual(
    old.charts?.flatMap((chart) => chart.items.map((row) => row.amount)),
    ["73.78"]
  );
});

test("ambiguous day requests and accounts outside the current calendar page cannot expose records", async () => {
  const first = await ask(query);
  const second = await ask("下一页", first);
  const replies = await Promise.all([
    ask("账户3 2026-11-03 的交易流水", first),
    ask("账户4 2026-11-03 的收益归因", first),
    ask(attribution, second),
    ask(trades, second),
    ask("2026-11-03 的收益归因", first),
    ask("2026-11-03 的交易流水", first),
    ask("这天的交易流水", first),
  ]);
  for (const result of replies) {
    noData(result);
  }
});

test("a selected day pins the exact account, monthly revision and date for attribution, trades and fees", async () => {
  const first = await ask(query);
  const contribution = await ask(attribution, first);
  const list = await ask(trades, first);
  for (const result of [contribution, list]) {
    const review = scope(result);
    assert.equal(review.account, 1);
    assert.deepEqual(review.period, {
      start: date,
      end: date,
      versions: [november.revision],
    });
    assert.equal(result.calendars, undefined);
  }
  assert.deepEqual(
    contribution.charts?.map((chart) => chart.items.map((row) => row.amount)),
    [["41.75"]]
  );
  assert.deepEqual(scope(list).windowRows?.choices, [1]);
  assert.ok(
    list.text.includes("931") && !list.text.includes("2026-11-04"),
    list.text
  );
  const detail = await ask(fees, list);
  assert.equal(scope(detail).account, 1);
  assert.deepEqual(scope(detail).period, scope(list).period);
  for (const word of ["#3-1", "6.25", date, "已隐藏"]) {
    assert.ok(detail.text.includes(word), detail.text);
  }
  assert.ok(
    !(detail.text.includes("8.38") || detail.text.includes("2.37")),
    detail.text
  );
});

test("refreshing either the source month or selected directory invalidates both paging and old daily references", async () => {
  const first = await ask(query);
  const list = await ask(trades, first);
  await Promise.all(
    history.flatMap((changed) => {
      const updated = history.map((m) =>
        m === changed ? { ...m, revision: randomUUID() } : m
      );
      return [
        ask("下一页", first, updated),
        ask(attribution, first, updated),
        ask(trades, first, updated),
        ask(fees, list, updated),
      ].map(async (reply) => {
        const result = await reply;
        noData(result);
        assert.equal(result.review, undefined, result.text);
        assert.ok(result.text.includes("已更新"), result.text);
      });
    })
  );
});

test("unknown securities, invalid dates and conflicting account requests cannot broaden into a ledger listing", async () => {
  const first = await ask(query);
  const invalid = await Promise.all([
    ask("11月未知证券的盈亏日历"),
    ask("11月账户1和账户2的盈亏日历"),
    ask("账户99 2026-11-03 的交易流水", first),
    ask("账户1 2026-11-03 的未知证券收益归因", first),
    ask("账户1 2026-11-03 的0001011交易流水", first),
    ask("账户1 2026-11-05 的交易流水", first),
    ask("账户1 2026-11-31 的收益归因", first),
    ask("账户1 2026-11-31 的交易流水", first),
    ask("账户1和账户2 2026-11-03 的交易流水", first),
  ]);
  for (const result of invalid) {
    noData(result);
  }
});

test("legacy reports and outside-period fund values do not invent matches, zeroes or calendar profits", async () => {
  const legacy = { ...book("A", date, "41.75", 931), attribution: undefined };
  const fund: ThsHistoryAccount = {
    ...book("F", date, "73.78", 932),
    kind: "fund",
    cleared: null,
    daily: [],
    profit: null,
    profitUnavailable: "outside-period",
  };
  const source = month(november.through, legacy, fund);
  const selected = month(today, book("A", today, "5123", 941), {
    ...book("F", today, "-5842", 942),
    kind: "fund",
    cleared: null,
  });
  const result = await ask(query, undefined, [source, selected]);
  const [old, unavailable] = result.calendars ?? [];
  assert.deepEqual(old?.days, [
    {
      date,
      profit: "41.75",
      calendarProfit: null,
      entries: 1,
      status: "incomplete",
    },
  ]);
  assert.equal(unavailable?.kind, "fund");
  assert.deepEqual(unavailable?.days, [
    {
      date,
      profit: null,
      calendarProfit: null,
      entries: 1,
      status: "incomplete",
    },
  ]);
  assert.ok(!result.text.includes("73.78"), result.text);
});

test("calendar figures and extreme dates refer to the last source month even through a trade and return", async () => {
  const page = await ask(query);
  const loss = await ask("账户2哪天亏得最多？", page);
  cards(loss, [2]);
  assert.equal(scope(loss).calendar?.focus, "worst", loss.text);
  assert.ok(loss.text.includes("-212.34"));
  const why = await ask("那天的收益归因", loss);
  assert.equal(scope(why).period?.start, date, why.text);
  assert.equal(scope(why).account, 2);
  const day = await ask("账户1 3号的收益归因", page);
  assert.deepEqual(day, await ask(attribution, page));
  const rows = await ask("那天的交易流水", day);
  assert.deepEqual(scope(rows).windowRows?.choices, [1], rows.text);
  const detail = await ask("L1 的手续费和备注", rows);
  assert.ok(detail.text.includes("6.25"), detail.text);
  const back = await ask("返回日历", detail);
  cards(back, [1]);
  const missing = await ask("账户1 5号的交易流水", back);
  noData(missing);
  assert.ok(missing.text.includes("不") && missing.text.includes("零"));
});

test("monthly navigation respects the cutoff and keeps explicit date ranges and trends separate", async () => {
  const current = await ask("盈亏日历");
  assert.equal(scope(current).calendar?.month, december.month);
  const past = await ask("上个月呢", current);
  cards(past, [1, 2]);
  cards(await ask("只看第一个账户呢", past), [1]);
  const back = await ask("所选月的盈亏日历", past);
  assert.deepEqual(back.calendars, current.calendars);
  const missing = await ask("10月的盈亏日历", back);
  assert.ok(missing.text.includes("同步") && missing.text.includes("2026-10"));
  const sparse = month("2026-11-04", a);
  const result = await ask(query, undefined, [sparse, december]);
  assert.equal(result.calendars?.[0]?.through, "2026-11-04");
  const trend = await ask("最近三天每日盈亏", current);
  assert.equal(scope(trend).trend?.periods.length, 3, trend.text);
  const invalid = [
    "2026-11-03到2026-11-09的盈亏日历",
    "11月和12月的盈亏日历",
    "明年的日历",
    "账户1 31号的交易流水",
  ];
  for (const reply of await Promise.all(invalid.map((q) => ask(q, past)))) {
    noData(reply);
  }
});

test("loss ties do not silently choose one day and missing days never become a zero-profit winner", async () => {
  const item = book("A", date, "-3", 931);
  const [first] = item.daily;
  assert.ok(first);
  item.daily.push(
    { ...first, date: "2026-11-04" },
    { ...first, date: "2026-11-05", profit: null }
  );
  const months = [month(november.through, item), december];
  const loss = await ask("11月账户1哪天亏得最多", undefined, months);
  assert.equal(scope(loss).calendar?.focus, "worst", loss.text);
  assert.ok(loss.text.includes("3 日、4 日"), loss.text);
  const unsure = await ask("那天的流水", loss, months);
  assert.ok(unsure.text.includes("并列") && !unsure.charts, unsure.text);
  const positive = await ask("哪天赚得最多？", loss, months);
  assert.ok(positive.text.includes("未见已知盈利日"), positive.text);
  const none = await ask("当天的收益归因", positive, months);
  noData(none);
});

test("a stored calendar is bound to its original review, month, order, cutoff and account list", async () => {
  const result = await ask(query);
  const [card, other] = cards(result, [1, 2]);
  assert.ok(card && other);
  const [day] = card.days;
  assert.ok(day);
  for (const calendars of [
    [],
    [other, card],
    [card, card],
    [card],
    [{ ...card, days: [...card.days, day] }, other],
    [{ ...card, days: [{ ...day, date: "2026-12-01" }] }, other],
    [{ ...card, days: [{ ...day, profit: null }] }, other],
    [{ ...card, days: [{ ...day, profit: "Infinity" }] }, other],
    [{ ...card, through: "2026-11-02" }, other],
    [{ ...card, name: "private-id" }, other],
  ]) {
    assert.equal(
      chatResponseSchema.safeParse({ ...result, calendars }).success,
      false
    );
  }
  assert.equal(
    chatResponseSchema.safeParse({ ...result, review: undefined }).success,
    false
  );
});

test("day questions preserve gain, loss, stock and named security filters", async () => {
  const answer = await ask(query);
  const negative = await ask("账户2 3号哪些股票拖累了我？", answer);
  assert.equal(scope(negative).direction, "loss", negative.text);
  assert.equal(scope(negative).instrument, "stock");
  assert.equal(scope(negative).account, 2);
  assert.equal(negative.charts?.[0]?.items[0]?.amount, "-212.34");
  const noGain = await ask("账户2 3号哪些股票盈利？", answer);
  assert.equal(scope(noGain).direction, "gain", noGain.text);
  assert.equal(noGain.charts, undefined);
  const positive = await ask("账户1 3号的收益归因", answer);
  const filtered = await ask("那天青山工业的交易流水", positive);
  assert.equal(scope(filtered).symbol, "000101", filtered.text);
  assert.deepEqual(scope(filtered).windowRows?.choices, [1]);
  const follow = await ask("4号有哪些交易？", positive);
  assert.equal(scope(follow).period?.start, "2026-11-04", follow.text);
  assert.equal(scope(follow).account, 1);
  assert.ok(follow.text.includes("8.38") && !follow.text.includes("6.25"));
  const unknown = await ask("账户2 3号未知证券的交易流水", answer);
  noData(unknown);
  assert.deepEqual(unknown.review, answer.review);
});

test("a repeated day reference follows the explicit date, never an earlier trade or a whole month", async () => {
  const calendar = await ask(query);
  const rows = await ask("账户1 4号有哪些交易？", calendar);
  assert.equal(scope(rows).period?.start, "2026-11-04");
  const day = await ask("账户1 11月3日 当天的盈亏", rows);
  assert.equal(scope(day).period?.start, date, day.text);
  assert.equal(scope(day).period?.end, date);
  assert.equal(scope(day).account, 1);
  assert.equal(day.charts?.[0]?.items[0]?.amount, "41.75");
  assert.deepEqual(await ask("那天的盈亏呢？", day), day);
  const worst = await ask("账户2哪天亏得最多？", calendar);
  const loss = await ask("当天的盈亏", worst);
  assert.equal(loss.charts?.[0]?.items[0]?.amount, "-212.34", loss.text);
  const questions = ["11月31日当天的盈亏", "11月3日到4日当天的盈亏"];
  for (const invalid of await Promise.all(questions.map((q) => ask(q, rows)))) {
    noData(invalid);
    assert.deepEqual(invalid.review, rows.review);
  }
});
