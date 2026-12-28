import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  chatResponseSchema,
  type StoredThsMonth,
  type ThsHistoryAccount,
} from "@milo/contracts";
import { renderCashReport } from "./ths-cash-report.js";
import { type PeriodContext, periodDirectory } from "./ths-period-review.js";

type Scope = Parameters<typeof renderCashReport>[1];
const cash = {
  startAsset: "100",
  endAsset: "100",
  moneyIn: "20",
  moneyOut: "10",
  bonus: "2",
  profit: "-10",
};

function account(i: number): ThsHistoryAccount {
  return {
    externalId: `private-id-${i}`,
    name: `private-name-${i}`,
    kind: "stock",
    daily: [],
    transactions: [],
    cleared: [],
    currency: "CNY",
    sourceAsOf: "private-clock",
    profit: cash.profit,
    cash,
  };
}

function month(index: number, accounts: ThsHistoryAccount[]): StoredThsMonth {
  const through = new Date(Date.UTC(1926, index + 1, 0))
    .toISOString()
    .slice(0, 10);
  return {
    month: through.slice(0, 7),
    through,
    accounts,
    revision: randomUUID(),
    importedAt: "2026-01-04T18:00:00Z",
  };
}

const hidden = /private/iu;
function setup(months: StoredThsMonth[], start = "1926-01-01") {
  const anchor = months.at(-1);
  assert.ok(anchor);
  const period = {
    start,
    end: anchor.through,
    versions: months.map((m) => m.revision),
  };
  const current = periodDirectory(anchor, months, period);
  const context: PeriodContext = {
    period,
    months,
    current,
    previous: current,
    inherited: undefined,
    question: "",
  };
  return (patch: Partial<Scope> = {}) => {
    const result = chatResponseSchema.parse(
      renderCashReport(context, {
        kind: "ths",
        view: "cash",
        month: anchor.month,
        revision: anchor.revision,
        period,
        ...patch,
      })
    );
    assert.doesNotMatch(JSON.stringify(result), hidden);
    assert.ok(result.review?.kind === "ths");
    assert.deepEqual(result.review.period, period);
    return { text: result.text, page: result.review.offset };
  };
}

const labels = /\*\*账户 (?<number>\d+) · [^\n*]+\*\*/gu;
function numbers(text: string) {
  return [...text.matchAll(labels)].map((m) => m.groups?.number);
}

test("summary pages retain directory numbers and never disclose labels or mix denominations", () => {
  const accounts = Array.from({ length: 7 }, (_, i) => account(i + 1));
  const fund = {
    ...account(8),
    kind: "fund" as const,
    currency: "USD",
    cleared: null,
  };
  const render = setup([month(0, [...accounts, fund])]);
  const first = render();
  assert.deepEqual(numbers(first.text), ["1", "2", "3", "4", "5", "6"]);
  assert.ok(first.text.includes("第 1/2 页") && first.text.includes("下一页"));
  assert.ok(
    first.text.includes("资产变化 0.00") && first.text.includes("净转入 +10.00")
  );
  assert.ok(
    first.text.includes("投资盈亏 -10.00") && first.text.includes("分红 2.00")
  );
  assert.ok(!first.text.includes("USD"));
  const last = render({ offset: 1 });
  assert.deepEqual(numbers(last.text), ["7", "8"]);
  assert.ok(last.text.includes("上一页") && last.text.includes("USD"));
  assert.deepEqual(numbers(render({ asset: "fund" }).text), ["8"]);
  assert.equal(render({ offset: 2 }).page, 1);
  assert.deepEqual(render({ offset: -1 }), { page: 0, text: "已经是第一页。" });
  assert.ok(!render({ account: 8, asset: "stock" }).text.includes("10.00"));
});

test("ledger timestamps belong to the account and month, separately from import time", () => {
  const old = "1926/01/31 17:00:00";
  const latest = "1926-02-28T13:45:00+0800";
  const render = setup([
    month(0, [account(2), { ...account(1), sourceAsOf: old }]),
    month(1, [{ ...account(1), sourceAsOf: latest }, account(2)]),
  ]);
  const summary = render().text;
  assert.ok(summary.includes(`末月账本时点 ${latest}`));
  assert.ok(summary.includes("同步于北京时间"));
  assert.ok(!summary.includes(old));
  const details = render({ cashDetail: true }).text;
  assert.ok(details.includes(`1926-01** · 当月账本时点 ${old}`));
  assert.ok(details.includes(`1926-02** · 当月账本时点 ${latest}`));
  assert.ok(
    !render({ account: 2, cashDetail: true }).text.includes("账本时点")
  );
});

test("a detail page may split the same account across months and preserves missing account warnings", () => {
  const render = setup(
    Array.from({ length: 4 }, (_, i) =>
      month(
        i,
        i === 3
          ? [account(1), account(2), account(3)]
          : [account(2), account(1)]
      )
    )
  );
  const first = render({ cashDetail: true });
  assert.deepEqual(numbers(first.text), ["1", "1", "1", "1", "2", "2"]);
  assert.ok(first.text.includes("账户 2 · 股票 · CNY · 1926-02"));
  const last = render({ cashDetail: true, offset: 1 });
  assert.deepEqual(numbers(last.text), ["2", "2", "3"]);
  assert.ok(last.text.includes("账户 2 · 股票 · CNY · 1926-03"));
  assert.ok(
    last.text.includes("1926-01、1926-02、1926-03 的月报中没有该账户记录") &&
      last.text.includes("返回资产变动")
  );
  assert.deepEqual(numbers(render({ cashDetail: true, account: 2 }).text), [
    "2",
    "2",
    "2",
    "2",
  ]);
});

test("partial dates cannot reveal the full month's amounts, and a nonzero tiny residual cannot display as zero", () => {
  const partial = setup(
    [
      month(0, [
        {
          ...account(1),
          daily: [
            {
              date: "1926-01-15",
              profit: "7777",
              asset: "120",
              netAsset: null,
              netValue: null,
            },
            {
              date: "1926-01-20",
              profit: "4",
              asset: null,
              netAsset: null,
              netValue: null,
            },
          ],
        },
      ]),
    ],
    "1926-01-16"
  )();
  assert.ok(
    partial.text.includes("资产变化 -20.00") &&
      partial.text.includes("1 天日盈亏小计 +4.00")
  );
  assert.ok(!(partial.text.includes("7777") || partial.text.includes("10.00")));
  const tiny = setup([
    month(0, [{ ...account(1), cash: { ...cash, endAsset: "100.0001" } }]),
  ])();
  assert.ok(tiny.text.includes("未解释差额 +0.0001"));
  assert.ok(!tiny.text.includes("已对平"));
});

test("reports across 1,200 consecutive unbalanced months remain bounded and explain boundary gaps", () => {
  const render = setup(
    Array.from({ length: 1200 }, (_, i) =>
      month(i, [
        {
          ...account(1),
          profit: "1e60",
          cash: {
            startAsset: "1e60",
            endAsset: "-1e60",
            moneyIn: "1e60",
            moneyOut: "1e60",
            profit: "-1e60",
            bonus: "1e60",
          },
        },
      ])
    )
  );
  const summary = render();
  assert.ok(
    summary.text.includes("未完全核对") && summary.text.includes("按月明细")
  );
  assert.ok(summary.text.length < 16_000);
  const last = render({ offset: 199, cashDetail: true });
  assert.ok(last.text.includes("第 200/200 页"));
  assert.ok(last.text.includes("2025-06 期末与 2025-07 期初资产"));
  assert.ok(last.text.includes("2025-12") && !last.text.includes("已对平"));
  assert.ok(last.text.length < 16_000);
});
