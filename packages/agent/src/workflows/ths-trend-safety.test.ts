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
const query = "11月、7月和9月，哪些股票持续拖累？";
const inspect = "R1 第2期的交易流水";
const hidden = /private-|同名模拟账户|空档证券/u;
const firstRow = /^R1\b.*000101/u;
const secondRow = /^R2\b.*000101/u;
const evidence = /00010\d|青山工业|账户盈亏|#\d+-\d+|\bL\d+\b/u;
const gapMonths = /2026-08|2026-10/u;

function book(
  id: string,
  date: string,
  quantity: number,
  ...profits: number[]
): ThsHistoryAccount {
  const profit = String(profits.reduce((sum, n) => sum + n, 0));
  const items = profits.map((n, index) => ({
    symbol: String(101 + index).padStart(6, "0"),
    name: index ? `样本股${index}` : "青山工业",
    market: "SZ",
    type: "stock",
    profit: String(n),
  }));
  const externalId = `manual_id:private-${id}`;
  return {
    name: "同名模拟账户",
    externalId,
    kind: "stock",
    currency: "CNY",
    cash: null,
    cleared: [],
    sourceAsOf: null,
    profit,
    transactions: [
      {
        symbol: "000101",
        name: "青山工业",
        date,
        operation: "买入",
        quantity: String(quantity),
        price: "10",
        amount: String(-10 * quantity),
        cost: null,
        fee: "1.75",
        note: externalId,
      },
    ],
    daily: [{ date, profit, asset: null, netAsset: null, netValue: null }],
    attribution: { total: profit, items, days: [{ date, profit, items }] },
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

// Same names and securities, but two independent books in different orders.
const july = month(
  "2026-07-31",
  book("A", "2026-07-03", 701, -12, 5),
  book("B", "2026-07-04", 702, -5, 2)
);
const september = month(
  "2026-09-30",
  book("B", "2026-09-04", 902, -9, 2),
  book("A", "2026-09-03", 901, -8, 3)
);
const november = month(
  "2026-11-30",
  book("A", "2026-11-03", 1101, -4, 1),
  book("B", "2026-11-04", 1102, -13, 2)
);
const anchor = month(
  today,
  book("A", today, 1201, 5000),
  book("B", today, 1202, -9000)
);
const required = [july, september, november];
const history = [...required, anchor];
const never = () => assert.fail("local trend accessed an unrelated tool");

async function ask(content: string, prior?: ChatResponse, months = history) {
  const request = chatRequestSchema.parse({
    local: true,
    historyMonth: anchor.month,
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
  assert.equal(review.month, anchor.month);
  return review;
}

function trend(answer: ChatResponse) {
  const review = scope(answer);
  assert.ok(review.view === "trend" && review.trend, answer.text);
  return review.trend;
}

function series(answer: ChatResponse) {
  return answer.charts?.map((chart) => [
    chart.currency,
    chart.items.map((item) => item.series),
  ]);
}

function noData(answer: ChatResponse) {
  assert.equal(answer.charts, undefined, answer.text);
  assert.doesNotMatch(answer.text, evidence);
}

test("three disjoint periods pin their own revisions and omit both gaps and the selected month", async () => {
  const answer = await ask(query);
  const current = trend(answer);
  const ranges = required.map((m) => ({
    start: `${m.month}-01`,
    end: m.through,
  }));
  assert.deepEqual(
    current.periods,
    required.map((m, i) => ({
      ...ranges[i],
      versions: [m.revision],
    }))
  );
  assert.deepEqual(current.filters, ["dragging"]);
  assert.deepEqual(current.choices, [1, 2]);
  assert.deepEqual(series(answer), [
    ["账户 1 · CNY", [["-12", "-8", "-4"]]],
    ["账户 2 · CNY", [["-5", "-9", "-13"]]],
  ]);
  for (const chart of answer.charts ?? []) {
    assert.deepEqual(chart.trendPeriods, ranges);
    assert.equal(chart.items[0]?.amount, chart.items[0]?.series?.at(-1));
  }
  assert.match(answer.charts?.[0]?.items[0]?.label ?? "", firstRow);
  assert.match(answer.charts?.[1]?.items[0]?.label ?? "", secondRow);
  const other = book("C", "2026-08-07", 812, 6000);
  const row = other.attribution?.days[0]?.items?.[0];
  assert.ok(row);
  row.name = "空档证券";
  const august = month("2026-08-31", other);
  const october = month("2026-10-31", book("A", "2026-10-07", 1012, -8000));
  const filled = [july, august, september, october, november, anchor];
  assert.deepEqual(await ask(query, undefined, filled), answer);
  assert.deepEqual(await ask("R1", answer, filled), await ask("R1", answer));
});

test("a trend reference keeps the original account and security when opening a reordered period", async () => {
  const answer = await ask(query);
  const first = await ask("R1", answer);
  assert.equal(scope(first).account, 1);
  assert.equal(scope(first).symbol, "000101");
  assert.deepEqual(series(first), [["账户 1 · CNY", [["-12", "-8", "-4"]]]]);
  const second = await ask("R2", answer);
  assert.equal(scope(second).account, 2);
  assert.deepEqual(series(second), [["账户 2 · CNY", [["-5", "-9", "-13"]]]]);
  const joint = await ask("只看持续拖累且逐期改善的股票", answer);
  assert.deepEqual(trend(joint).filters, ["dragging", "improving"]);
  assert.equal(trend(joint).matchAll, true);
  assert.deepEqual(series(joint), series(first));
  const list = await ask(inspect, answer);
  assert.deepEqual(scope(list).period, trend(answer).periods[1]);
  assert.deepEqual(scope(list).windowRows?.choices, [1]);
  assert.equal(scope(list).account, 1);
  assert.ok(
    list.text.includes("2026-09-03") && list.text.includes("901"),
    list.text
  );
  assert.ok(!list.text.includes("2026-09-04"), list.text);
  const detail = await ask("L1", list);
  assert.ok(
    detail.text.includes("#2-1") && detail.text.includes("已隐藏"),
    detail.text
  );
});

test("three partial date ranges exclude other days in the same reports from amounts and row selection", async () => {
  const months = structuredClone(history);
  for (const m of months.slice(0, 3)) {
    const a = m.accounts.find((b) => b.externalId === "manual_id:private-A");
    const extra = book("A", `${m.month}-19`, 999, 8000);
    assert.ok(a?.attribution && extra.attribution);
    a.daily.push(...extra.daily);
    a.attribution.days.push(...extra.attribution.days);
    a.transactions.push(...extra.transactions);
  }
  const answer = await ask(
    "7月1日到5日、9月1日到5日和11月1日到5日，哪些股票持续拖累？",
    undefined,
    months
  );
  assert.deepEqual(series(answer), series(await ask(query)));
  assert.deepEqual(
    trend(answer).periods.map((p) => p.end),
    ["2026-07-05", "2026-09-05", "2026-11-05"]
  );
  const list = await ask(inspect, answer, months);
  assert.deepEqual(scope(list).windowRows?.choices, [1]);
  assert.ok(
    list.text.includes("2026-09-03") && !list.text.includes("2026-09-19"),
    list.text
  );
});

test("historical accounts absent from the selected directory remap by identity for a single period", async () => {
  const other = month(today, book("C", today, 1203, 3000));
  const books = [...required, other];
  const answer = await ask(query, undefined, books);
  assert.deepEqual(trend(answer).choices, [1, 2]);
  assert.equal(scope(await ask("R1", answer, books)).account, 2);
  const list = await ask(inspect, answer, books);
  assert.equal(scope(list).account, 3);
  assert.ok(
    list.text.includes("2026-09-03") && list.text.includes("901"),
    list.text
  );
  assert.ok(!list.text.includes("2026-09-04"), list.text);
  const detail = await ask("L1", list, books);
  assert.ok(detail.text.includes("#2-1"), detail.text);
});

test("account details in instrument labels are redacted in text, chart and focused replies", async () => {
  const latest = structuredClone(november);
  const [account] = latest.accounts;
  const instrument = account?.attribution?.days[0]?.items?.[0];
  assert.ok(account && instrument);
  instrument.name = account.name;
  const months = [july, september, latest, anchor];
  const result = await ask(query, undefined, months);
  assert.ok(
    result.charts?.[0]?.items[0]?.label.includes("已隐藏"),
    result.text
  );
  const selected = await ask("R1", result, months);
  assert.ok(selected.text.includes("已隐藏"), selected.text);
  assert.equal(scope(selected).symbol, "000101");
});

test("an absent or short required month prevents a partial chart, with no request for gap months", async () => {
  await Promise.all(
    required.flatMap((item) => {
      const missing = history.filter((m) => m !== item);
      const short = history.map((m) =>
        m === item ? { ...m, through: `${m.month}-20` } : m
      );
      return [missing, short].map(async (months) => {
        const result = await ask(query, undefined, months);
        noData(result);
        assert.ok(
          result.text.includes(item.month) && result.text.includes("同步"),
          result.text
        );
        assert.doesNotMatch(result.text, gapMonths);
      });
    })
  );
});

test("a refreshed period or directory invalidates R choices, filters, paging and trade requests", async () => {
  const answer = await ask(query);
  await Promise.all(
    history.flatMap((item) => {
      const refreshed = history.map((m) =>
        m === item ? { ...m, revision: randomUUID() } : m
      );
      return ["R1", inspect, "逐期改善的呢", "下一页"].map(async (q) => {
        const stale = await ask(q, answer, refreshed);
        noData(stale);
        assert.equal(stale.review, undefined, stale.text);
        assert.ok(stale.text.includes("已更新"), stale.text);
      });
    })
  );
});

test("numbered choices are restricted to the last visible page, even for transaction drill-down", async () => {
  const months = required.map((m, i) =>
    month(
      m.through,
      book(
        "A",
        `${m.month}-05`,
        101,
        ...Array.from({ length: 8 }, () => -5 + i)
      )
    )
  );
  months.push(anchor);
  const first = await ask("7月、9月和11月账户1的股票盈亏", undefined, months);
  assert.deepEqual(trend(first).choices, [1, 2, 3, 4, 5, 6]);
  const next = await ask("下一页", first, months);
  assert.deepEqual(trend(next).choices, [7, 8]);
  const previous = await ask("上一页", next, months);
  assert.deepEqual(previous, first);
  assert.ok((await ask("上一页", first, months)).text.includes("第一页"));
  assert.equal(scope(await ask("R7", next, months)).symbol, "000107");
  const rejected = await Promise.all([
    ask("R7", first, months),
    ask("R1", next, months),
    ask(inspect, next, months),
  ]);
  for (const stale of rejected) {
    noData(stale);
    assert.ok(stale.text.includes("编号"), stale.text);
  }
});

test("unknown or conflicting selectors cannot broaden into a chart or choose a transaction", async () => {
  const filters = ["未知证券", "0001011", "999999", "账户99", "股票和基金"];
  const answer = await ask(query);
  const invalid = [
    "R1和R2",
    "R01",
    "R1 B1",
    "R3",
    "R1 第4期的交易流水",
    "R1 第2期和第3期的交易流水",
    "R1 第2期的未知证券交易流水",
    "R1 R2 第2期的交易流水",
    "R1 8月的交易流水",
  ];
  const rejected = await Promise.all([
    ask("R1"),
    ...filters.map((filter) => ask(`7月、9月和11月的${filter}盈亏`)),
    ...invalid.map((q) => ask(q, answer)),
  ]);
  for (const result of rejected) {
    noData(result);
  }
});
