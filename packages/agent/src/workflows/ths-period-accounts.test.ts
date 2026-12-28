import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type ChatResponse,
  chatRequestSchema,
  chatResponseSchema,
  type StoredThsMonth,
  thsMonthSchema,
} from "@milo/contracts";
import { localReview } from "./local-review.js";

function report(through: string, ids: string[]): StoredThsMonth {
  const date = through;
  const profit = "2";
  const items = [
    { symbol: "000101", name: "青山工业", type: "stock", market: "SZ", profit },
  ];
  const accounts = ids.map((id) => ({
    externalId: `private-${id}`,
    name: "private-name",
    kind: "stock",
    currency: "CNY",
    sourceAsOf: null,
    profit,
    transactions: [],
    cleared: [],
    cash: null,
    daily: [{ date, profit, netValue: null, asset: null, netAsset: null }],
    attribution: { total: profit, items, days: [{ date, profit, items }] },
  }));
  return {
    ...thsMonthSchema.parse({ month: through.slice(0, 7), through, accounts }),
    revision: randomUUID(),
    importedAt: `${through}T00:00:00.000Z`,
  };
}

const anchor = report("2026-12-09", ["A", "B", "C", "D"]);
const year = Array.from({ length: 12 }, (_, i) => {
  const end = new Date(Date.UTC(2025, i + 1, 0)).toISOString().slice(0, 10);
  const ids = ["E", "F", "G", "H", "I"];
  if (i !== 1 && i !== 6) {
    ids.push("J");
  }
  return report(end, ids);
});
const hidden = /同步|账户 [1-4]（/u;
const never = () => assert.fail("unexpected dependency");

async function ask(content: string, prior?: ChatResponse, months = year) {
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
        history: () => Promise.resolve(anchor),
        historyRange: (start, end) =>
          Promise.resolve(
            months.filter((m) => m.month >= start && m.month <= end)
          ),
        journal: never,
        snapshots: never,
        plan: never,
      },
      new AbortController().signal,
      anchor.through
    )
  );
  assert.ok(!JSON.stringify(result).includes("private"));
  return result;
}

test("only accounts in the requested year occupy pages and their original numbers remain selectable", async () => {
  const first = await ask("去年所有账户的收益归因");
  assert.deepEqual(
    first.charts?.map((c) => c.currency),
    ["账户 5 · CNY", "账户 6 · CNY", "账户 7 · CNY", "账户 8 · CNY"]
  );
  assert.ok(first.text.includes("第 1/2 页"));
  assert.doesNotMatch(first.text, hidden);
  const next = await ask("下一页", first);
  assert.ok(next.text.includes("第 2/2 页"));
  assert.deepEqual(
    next.charts?.map((c) => c.currency),
    ["账户 9 · CNY"]
  );
  assert.ok(next.text.includes("账户 10（"));
  assert.ok(next.text.includes("2025-02、2025-07"));
  const focused = await ask("只看账户9", next);
  assert.deepEqual(
    focused.charts?.map((c) => c.items[0]?.amount),
    ["24"]
  );
  assert.ok(focused.text.includes("账户 9（"));
  const defaults = await ask("去年收益归因");
  assert.deepEqual(defaults.charts, first.charts);
  const stocks = await ask("去年股票账户收益归因");
  assert.deepEqual(stocks.charts, first.charts);
  assert.doesNotMatch(stocks.text, hidden);
});

test("missing account records are distinct from a missing monthly report", async () => {
  const absent = await ask("去年账户1的收益归因");
  assert.ok(absent.text.includes(year.map((m) => m.month).join("、")));
  const partial = await ask("去年账户10的收益归因");
  assert.ok(partial.text.includes("2025-02、2025-07"));
  for (const answer of [absent, partial]) {
    assert.equal(answer.charts, undefined);
    assert.ok(
      answer.text.includes("没有该账户记录") && answer.text.includes("不按零")
    );
    assert.ok(
      !(answer.text.includes("同步") || answer.text.includes("核对一致"))
    );
  }
  const missing = await ask(
    "去年账户10的收益归因",
    undefined,
    year.filter((m) => m.month !== "2025-07")
  );
  assert.equal(missing.charts, undefined);
  assert.ok(
    missing.text.includes("缺少完整月报（2025-07）") &&
      missing.text.includes("同步")
  );
});

test("cash reports and their follow-ups use the same historical directory as contribution pages", async () => {
  const first = await ask("去年资产变动");
  assert.ok(first.text.includes("账户 5 · 股票 · CNY"), first.text);
  assert.ok(!first.text.includes("账户 1 ·"));
  assert.ok(
    first.text.includes("账户 10 · 股票") &&
      first.text.includes("2025-02、2025-07 的月报中没有该账户记录")
  );
  const byAccount = await ask("只看账户5", first);
  assert.ok(byAccount.text.includes("投资盈亏 +24.00"));
  const details = await ask("按月明细", byAccount);
  const next = await ask("下一页", details);
  assert.ok(next.text.includes("账户 5 · 股票 · CNY · 2025-07"));
  assert.ok(next.text.includes("账户 5 · 股票 · CNY · 2025-12"));
  const chart = await ask("收益归因", next);
  assert.equal(chart.charts?.[0]?.currency, "账户 5 · CNY");
  const absent = await ask("去年账户1的资产变动");
  assert.ok(
    absent.text.includes("没有该账户记录") && absent.text.includes("不按零")
  );
  assert.ok(!absent.text.includes("投资盈亏 +24.00"));
  const changed = year.map((m, i) =>
    i === 3 ? { ...m, revision: randomUUID() } : m
  );
  const stale = await ask("下一页", details, changed);
  assert.ok(stale.text.includes("已更新"));
  assert.equal(stale.review, undefined);
});
