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
const reversal = "11月和9月比，哪些股票从赚钱变成亏钱？";
const hidden = /private|干扰证券/u;
const firstLabel = /^B1\b.*000101/u;
const secondLabel = /^B2\b.*000101/u;

function book(
  id: string,
  date: string,
  a: number,
  b: number
): ThsHistoryAccount {
  const profit = String(a + b);
  const items = [
    {
      symbol: "000101",
      name: "青山工业",
      market: "SZ",
      type: "stock",
      profit: String(a),
    },
    {
      symbol: "600102",
      name: "海岸科技",
      market: "SH",
      type: "stock",
      profit: String(b),
    },
  ];
  return {
    name: "private-same-name",
    externalId: `private-${id}`,
    kind: "stock",
    currency: "CNY",
    cash: null,
    cleared: [],
    sourceAsOf: null,
    profit,
    transactions: [],
    daily: [{ date, profit, asset: null, netAsset: null, netValue: null }],
    attribution: { total: profit, items, days: [{ date, profit, items }] },
  };
}

function month(through: string, accounts: ThsHistoryAccount[]): StoredThsMonth {
  return {
    ...thsMonthSchema.parse({ month: through.slice(0, 7), through, accounts }),
    revision: randomUUID(),
    importedAt: `${through}T09:00:00.000Z`,
  };
}

// The selected month is only an account directory. Neither comparison window
// contains it. Both accounts deliberately have identical names and symbols.
const anchor = month(today, [
  book("A", today, 1000, -2000),
  book("B", today, 3000, -4000),
]);
const september = month("2026-09-30", [
  book("B", "2026-09-11", -31, 15),
  book("A", "2026-09-11", 16, -4),
]);
const november = month("2026-11-30", [
  book("A", "2026-11-06", -7, 2),
  book("B", "2026-11-06", 11, 24),
]);
const history = [september, november, anchor];
const never = () => assert.fail("comparison requested an unrelated service");

async function ask(
  question: string,
  prior?: ChatResponse,
  months = history,
  positionSnapshots: () => Promise<never[]> = never
) {
  const request = chatRequestSchema.parse({
    local: true,
    historyMonth: anchor.month,
    review: prior?.review,
    messages: [{ role: "user", content: question }],
  });
  const answer = chatResponseSchema.parse(
    await localReview(
      request,
      {
        history: () => Promise.resolve(anchor),
        historyRange: (first, last) =>
          Promise.resolve(
            months.filter((m) => m.month >= first && m.month <= last)
          ),
        journal: never,
        snapshots: never,
        positionSnapshots,
        plan: never,
      },
      new AbortController().signal,
      today
    )
  );
  assert.doesNotMatch(JSON.stringify(answer), hidden);
  return answer;
}

function comparison(answer: ChatResponse) {
  const scope = answer.review;
  assert.ok(
    scope?.kind === "ths" && scope.view === "comparison" && scope.comparison,
    answer.text
  );
  return scope.comparison;
}
function values(answer: ChatResponse) {
  return answer.charts?.map((chart) => [
    chart.currency,
    chart.items.map((row) => [row.previous, row.amount]),
  ]);
}

test("disjoint windows pin only their own months and ignore both missing and unrelated intermediate evidence", async () => {
  const result = await ask(reversal);
  const scope = comparison(result);
  assert.deepEqual(scope.earlier, {
    start: "2026-09-01",
    end: "2026-09-30",
    versions: [september.revision],
  });
  assert.deepEqual(scope.later, {
    start: "2026-11-01",
    end: "2026-11-30",
    versions: [november.revision],
  });
  assert.equal(scope.filter, "gainToLoss");
  assert.deepEqual(scope.choices, [1]);
  assert.ok(result.text.includes("由盈转亏"), result.text);
  assert.deepEqual(values(result), [["账户 1 · CNY", [["16", "-7"]]]]);
  assert.match(result.charts?.[0]?.items[0]?.label ?? "", firstLabel);
  assert.deepEqual(result.charts?.[0]?.periods, [
    { start: "2026-09-01", end: "2026-09-30" },
    { start: "2026-11-01", end: "2026-11-30" },
  ]);
  const extra = book("C", "2026-10-16", 5000, -7000);
  const item = extra.attribution?.days[0]?.items?.[0];
  assert.ok(item);
  item.name = "干扰证券";
  const october = month("2026-10-31", [
    extra,
    book("A", "2026-10-16", -8000, 9000),
  ]);
  const filled = [september, october, november, anchor];
  assert.deepEqual(await ask(reversal, undefined, filled), result);
  assert.deepEqual(
    await ask("扭亏的呢", result, filled),
    await ask("扭亏的呢", result)
  );
});

test("same-name accounts keep their external identity through reorder, filtering and numbered drill-down", async () => {
  const result = await ask(reversal);
  const gain = await ask("扭亏的呢", result);
  assert.equal(comparison(gain).filter, "lossToGain");
  assert.deepEqual(comparison(gain).choices, [1, 2]);
  assert.deepEqual(values(gain), [
    ["账户 1 · CNY", [["-4", "2"]]],
    ["账户 2 · CNY", [["-31", "11"]]],
  ]);
  assert.match(gain.charts?.[1]?.items[0]?.label ?? "", secondLabel);
  const selected = await ask("B2", gain);
  assert.ok(selected.review?.kind === "ths", selected.text);
  assert.equal(selected.review.account, 2);
  assert.equal(selected.review.symbol, "000101");
  assert.deepEqual(values(selected), [["账户 2 · CNY", [["-31", "11"]]]]);
  const scoped = await ask("对比账户1青山工业9月和11月的收益");
  assert.deepEqual(values(scoped), [["账户 1 · CNY", [["16", "-7"]]]]);
});

test("a new comparison follows the old visible security, never the new ranking at the same index", async () => {
  const result = await ask(reversal);
  const next = await ask("11月和12月哪些股票由盈转亏", result);
  assert.ok(next.charts?.[0]?.items[0]?.label.includes("600102"));
  const selected = await ask("B1", result);
  const cases = [
    ["11月和12月这只股票呢", result],
    ["11月和12月这只股票呢", selected],
    ["11月和12月B1呢", result],
  ] as const;
  await Promise.all(
    cases.map(async ([q, prior]) => {
      const moved = await ask(q, prior);
      assert.deepEqual(values(moved), [["账户 1 · CNY", [["-7", "1000"]]]], q);
      assert.match(moved.charts?.[0]?.items[0]?.label ?? "", firstLabel);
      assert.equal(comparison(moved).earlier.start, "2026-11-01");
      const stale = await ask(q, prior, [
        { ...september, revision: randomUUID() },
        november,
        anchor,
      ]);
      assert.ok(
        stale.text.includes("已更新") && !stale.review && !stale.charts
      );
    })
  );
  const ambiguous = await ask("扭亏的呢", result);
  const clarification = await ask("11月和12月这只股票呢", ambiguous);
  assert.ok(clarification.text.includes("编号") && !clarification.charts);
  const positions = await ask(
    "11月和12月这只股票的仓位变化呢",
    result,
    history,
    () => Promise.resolve([])
  );
  assert.ok(
    positions.review?.kind === "ths" && positions.review.symbol === "000101",
    positions.text
  );
  assert.ok(positions.text.includes("前期") && positions.text.includes("后期"));
});

test("refreshing either non-anchor window invalidates both a filter follow-up and a displayed B choice", async () => {
  const initial = await ask(reversal);
  assert.deepEqual(comparison(initial).choices, [1]);
  const answers = await Promise.all(
    [september, november].flatMap((changed) => {
      const refreshed = history.map((m) =>
        m === changed ? { ...m, revision: randomUUID() } : m
      );
      return ["扭亏的呢", "B1"].map((q) => ask(q, initial, refreshed));
    })
  );
  for (const answer of answers) {
    assert.equal(answer.charts, undefined, answer.text);
    assert.equal(answer.review, undefined, answer.text);
    assert.ok(answer.text.includes("已更新"), answer.text);
  }
});

test("a missing or incomplete required month never becomes a partial two-period chart", async () => {
  await Promise.all(
    [september, november].flatMap((missing) => {
      const absent = history.filter((m) => m !== missing);
      const short = history.map((m) =>
        m === missing ? { ...m, through: `${m.month}-20` } : m
      );
      return [absent, short].map(async (months) => {
        const answer = await ask(reversal, undefined, months);
        assert.equal(answer.charts, undefined, answer.text);
        assert.ok(
          answer.text.includes(missing.month) && answer.text.includes("同步"),
          answer.text
        );
      });
    })
  );
});

test("an interior month is required, summed and revision-checked even when there is a separate gap between windows", async () => {
  const july = month("2026-07-31", [book("A", "2026-07-08", 7, 4)]);
  const august = month("2026-08-31", [book("A", "2026-08-13", 2, -3)]);
  const q = "对比账户1青山工业7月到9月和11月的收益";
  const missing = await ask(q, undefined, [july, ...history]);
  assert.equal(missing.charts, undefined, missing.text);
  assert.ok(
    missing.text.includes("2026-08") && !missing.text.includes("2026-10"),
    missing.text
  );
  const full = await ask(q, undefined, [july, august, ...history]);
  assert.deepEqual(comparison(full).earlier.versions, [
    july.revision,
    august.revision,
    september.revision,
  ]);
  assert.deepEqual(values(full), [["账户 1 · CNY", [["25", "-7"]]]]);
  const stale = await ask("B1", full, [
    july,
    { ...august, revision: randomUUID() },
    ...history,
  ]);
  assert.equal(stale.charts, undefined, stale.text);
  assert.equal(stale.review, undefined, stale.text);
  assert.ok(stale.text.includes("已更新"), stale.text);
});

test("ambiguous windows and unsupported filters cannot silently broaden into an unfiltered comparison", async () => {
  const invalid = [
    "9月和11月的0001011收益",
    "9月和11月的999999收益",
    "9月和11月未知证券的收益",
    "9月与9月和11月的收益",
    "9月1日到9月20日和9月10日到9月30日的收益",
    "9月和11月的收益率",
    "9月和11月的股票和基金盈亏",
    "9月和11月的股票账户和基金账户盈亏",
    "9月和11月的账户99收益",
  ];
  await Promise.all(
    invalid.map(async (q) => {
      const answer = await ask(q);
      assert.equal(answer.charts, undefined, q);
      assert.ok(
        !(answer.text.includes("同步") || answer.text.includes("B1")),
        q
      );
    })
  );
  const initial = await ask(reversal);
  const outOfRange = await ask("B2", initial);
  assert.equal(outOfRange.charts, undefined, outOfRange.text);
  assert.ok(outOfRange.text.includes("编号"), outOfRange.text);
});

test("an explicit third period requires its own monthly evidence", async () => {
  const missing = await ask("9月与10月和11月的收益");
  assert.ok(
    missing.text.includes("第2期") &&
      missing.text.includes("2026-10") &&
      missing.text.includes("同步"),
    missing.text
  );
  assert.equal(missing.charts, undefined);
});
