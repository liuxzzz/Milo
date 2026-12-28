import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  chatRequestSchema,
  chatResponseSchema,
  type StoredThsMonth,
  thsMonthSchema,
} from "@milo/contracts";
import { localReview } from "./local-review.js";

const today = "2026-12-27";
const never = () => assert.fail("unexpected non-monthly dependency");
const verified = /已返回记录按两位小数核对一致|已对平/u;
const monthProfit = /账户月盈亏\s*\+?1010\.00/u;
const dailyProfit = /日盈亏小计\s*\+?10\.00/u;
const difference = /差额\s*\+?1000\.00/u;
const opposite = /差额\s*-1000\.00/u;

// Monthly cash flows balance exactly. Each reported day also balances
// against its own securities, but the two sources disagree in February.
function year(offsetInMarch = false): StoredThsMonth[] {
  let balance = 1000;
  const profits = new Array<number>(12).fill(10);
  profits[1] = 1010;
  if (offsetInMarch) {
    profits[2] = -990;
  }
  return profits.map((value, i) => {
    const startAsset = String(balance);
    balance += value;
    const endAsset = String(balance);
    const profit = String(value);
    const through =
      i === 11
        ? today
        : new Date(Date.UTC(2026, i + 1, 0)).toISOString().slice(0, 10);
    const item = {
      symbol: "000101",
      name: "青山工业",
      market: "SZ",
      type: "stock",
      profit: "10",
    };
    const account = {
      externalId: "manual_id:sample",
      name: "模拟账户",
      currency: "CNY",
      kind: "stock",
      sourceAsOf: null,
      transactions: [],
      cleared: [],
      profit,
      cash: {
        startAsset,
        endAsset,
        profit,
        moneyIn: "0",
        moneyOut: "0",
        bonus: "0",
      },
      daily: [
        {
          date: through,
          profit: "10",
          asset: endAsset,
          netAsset: null,
          netValue: null,
        },
      ],
      attribution: {
        total: profit,
        items: [{ ...item, profit }],
        days: [{ date: through, profit: "10", items: [item] }],
      },
    };
    return {
      ...thsMonthSchema.parse({
        month: through.slice(0, 7),
        through,
        accounts: [account],
      }),
      revision: randomUUID(),
      importedAt: `${through}T00:00:00.000Z`,
    };
  });
}

async function ask(content: string, months: StoredThsMonth[]) {
  return chatResponseSchema.parse(
    await localReview(
      chatRequestSchema.parse({
        local: true,
        historyMonth: today.slice(0, 7),
        messages: [{ role: "user", content }],
      }),
      {
        history: async (key) => months.find((m) => m.month === key) ?? null,
        historyRange: async (a, b) =>
          months.filter((m) => a <= m.month && m.month <= b),
        snapshots: never,
        journal: never,
        plan: never,
      },
      new AbortController().signal,
      today
    )
  );
}

for (const cancel of [false, true]) {
  test(
    cancel
      ? "opposite monthly discrepancies cannot cancel in annual reports"
      : "annual contribution and cash summaries disclose the same monthly discrepancy",
    async () => {
      const months = year(cancel);
      const [contribution, cash] = await Promise.all([
        ask("今年赚了多少钱", months),
        ask("今年资产变动", months),
      ]);
      assert.equal(contribution.charts?.[0]?.items[0]?.amount, "120");
      for (const { text } of [contribution, cash]) {
        assert.ok(text.includes("2026-02"), text);
        assert.match(text, monthProfit);
        assert.match(text, dailyProfit);
        assert.match(text, difference);
        assert.doesNotMatch(text, verified);
        if (cancel) {
          assert.ok(text.includes("2026-03") && text.includes("-990.00"), text);
          assert.match(text, opposite);
        }
      }
    }
  );
}

test("a partial February range does not compare its daily subtotal with a full month", async () => {
  const months = year();
  const [contribution, cash] = await Promise.all([
    ask("2月26日到28日的收益归因", months),
    ask("2月26日到28日的资产变动", months),
  ]);
  assert.equal(contribution.charts?.[0]?.items[0]?.amount, "10");
  assert.match(cash.text, dailyProfit);
  for (const { text } of [contribution, cash]) {
    assert.doesNotMatch(text, monthProfit);
    assert.doesNotMatch(text, difference);
  }
});

test("an empty final partial month does not hide earlier monthly discrepancies", async () => {
  const [contribution, cash] = await Promise.all([
    ask("1月15日到3月20日的收益归因", year()),
    ask("1月15日到3月20日的资产变动", year()),
  ]);
  for (const answer of [contribution, cash]) {
    assert.match(answer.text, monthProfit);
    assert.match(answer.text, difference);
    assert.doesNotMatch(answer.text, verified);
  }
  assert.equal(contribution.charts, undefined);
  assert.ok(contribution.text.includes("无法核实完整区间"));
});
