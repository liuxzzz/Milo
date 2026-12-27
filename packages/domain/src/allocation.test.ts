import assert from "node:assert/strict";
import test from "node:test";
import {
  allocationChartSchema,
  type LedgerAccount,
  type LedgerAccountList,
  type LedgerHolding,
} from "@milo/contracts";
import { buildAllocation } from "./allocation.js";

function row(
  symbol: string,
  marketValue: string | null,
  currency: string | null = "CNY"
): LedgerHolding {
  return {
    name: null,
    symbol,
    quantity: "1",
    currency,
    marketValue,
    costBasis: "378968.02",
  };
}

function book(externalId: string, ...holdings: LedgerHolding[]): LedgerAccount {
  return {
    externalId,
    holdings,
    name: "隐私名称",
    holdingsImported: true,
    currency: "USD",
    totalAsset: "782386.44",
    sourceAsOf: "2026-05-01 10:00:00",
  };
}

function snapshot(...accounts: LedgerAccount[]): LedgerAccountList {
  return { accounts, importedAt: "2026-05-02T02:00:00Z", source: "ths" };
}

function read(
  data: LedgerAccountList,
  query?: Parameters<typeof buildAllocation>[1]
) {
  const { text, allocationChart } = buildAllocation(data, query);
  return { text, chart: allocationChartSchema.parse(allocationChart) };
}

test("allocation uses all same-currency positions, separates stock and fund, and scopes by snapshot ordinal", () => {
  const data = snapshot(
    book("stock:first", row("000001", "0.1"), row("U", "780", "USD")),
    book("fund:second", row("000001", "0.2"), row("S", "200", "SGD")),
    {
      ...book(
        "stock:third",
        row("000001", "0.2", " cny "),
        row("AUD-1", "50", "AUD")
      ),
      sourceAsOf: "2026-05-02",
    }
  );
  const before = structuredClone(data);
  const all = read(data, { currency: undefined, offset: undefined });
  assert.equal(all.chart.currency, "CNY");
  assert.deepEqual(all.chart.currencies, ["AUD", "CNY", "SGD", "USD"]);
  assert.equal(all.chart.accountCount, 3);
  assert.equal(all.chart.account, undefined);
  assert.equal(all.chart.total, "0.5");
  assert.equal(all.chart.largestPercent, "60.00");
  assert.equal(all.chart.topThreePercent, "100.00");
  assert.deepEqual(all.chart.items, [
    {
      rank: 1,
      fund: false,
      symbol: "000001",
      name: null,
      quantity: "2",
      marketValue: "0.3",
      weightPercent: "60.00",
    },
    {
      rank: 2,
      fund: true,
      symbol: "000001",
      name: null,
      quantity: "1",
      marketValue: "0.2",
      weightPercent: "40.00",
    },
  ]);
  assert.ok(all.text.includes("同币种持仓总市值 0.5 CNY"));
  assert.ok(all.text.includes("前 2 项合计占 100.00%"));
  assert.ok(all.text.includes("账户数据时点不完全一致"));
  assert.ok(!all.text.includes("000001"));
  const scoped = read(data, { account: 2, selected: 1 });
  assert.equal(scoped.chart.accountCount, 3);
  assert.equal(scoped.chart.account, 2);
  assert.equal(scoped.chart.total, "0.2");
  assert.deepEqual(scoped.chart.currencies, ["CNY", "SGD"]);
  assert.ok(
    scoped.text.includes("基金") && scoped.text.includes("占比 100.00%")
  );
  assert.ok(!scoped.text.includes("前 3 项"));
  assert.ok(!scoped.text.includes("时点不完全一致"));
  assert.equal(read(data, { currency: "USD" }).chart.total, "780");
  assert.deepEqual(data, before);
});

test("H selection jumps to the right page and preserves the whole group's denominator and leaders", () => {
  const data = snapshot(
    book(
      "stock:testing",
      ...Array.from({ length: 14 }, (_, i) =>
        row(`SYM${i + 1}`, String(14 - i))
      )
    )
  );
  const first = read(data);
  assert.equal(first.chart.items.length, 6);
  assert.equal(first.chart.count, 14);
  assert.equal(first.chart.total, "105");
  assert.equal(first.chart.topThreePercent, "37.14");
  const tail = read(data, { offset: 12 });
  assert.deepEqual(
    tail.chart.items.map((item) => item.rank),
    [13, 14]
  );
  assert.equal(tail.chart.largestPercent, "13.33");
  assert.equal(tail.chart.topThreePercent, "37.14");
  assert.equal(tail.chart.items[1]?.weightPercent, "0.95");
  const detail = read(data, { offset: 12, selected: 7 });
  assert.equal(detail.chart.offset, 6);
  assert.equal(detail.chart.selected, 7);
  assert.equal(detail.chart.items[0]?.rank, 7);
  assert.ok(detail.text.includes("H7") && detail.text.includes("股票"));
  assert.ok(detail.text.includes("数量 1，市值 8，占比 7.62%"));
  assert.ok(!detail.text.includes("SYM8"));
});

test("currency is never inferred from the account and unknown lots retain source order without totals, ranking or merging", () => {
  const data = snapshot(
    book(
      "stock:first",
      row("P", "3", null),
      row("P", "80", "US$"),
      row("EUR1", "90", "EUR"),
      row("USD1", "50", "USD")
    ),
    book("stock:other", { ...row("P", "1e1", ""), quantity: "2.5" }),
    { ...book("fund:hidden", row("miss", "2", null)), holdingsImported: false },
    book("fund:last", { ...row("P", "-2", null), quantity: "NaN" })
  );
  const initial = read(data);
  assert.equal(initial.chart.currency, "EUR");
  assert.deepEqual(initial.chart.currencies, ["EUR", "USD", "unknown"]);
  assert.equal(initial.chart.total, null);
  assert.equal(initial.chart.items[0]?.weightPercent, null);
  const raw = read(data, { currency: "unknown", selected: 3 });
  assert.deepEqual(raw.chart.byAccount, [
    { account: 1, count: 2 },
    { account: 2, count: 1 },
    { account: 4, count: 1 },
  ]);
  assert.equal(raw.chart.total, null);
  assert.equal(raw.chart.topThreePercent, null);
  assert.equal(raw.chart.largestPercent, null);
  assert.deepEqual(
    raw.chart.items.map(
      ({ account, symbol, fund, marketValue, quantity, weightPercent }) => [
        account,
        symbol,
        fund,
        marketValue,
        quantity,
        weightPercent,
      ]
    ),
    [
      [1, "P", false, "3", "1", null],
      [1, "P", false, "80", "1", null],
      [2, "P", false, "10", "2.5", null],
      [4, "P", true, null, null, null],
    ]
  );
  assert.ok(raw.text.includes("H3 · 账户 2"));
  assert.ok(raw.text.includes("数量 2.5，市值 10"));
  assert.ok(raw.text.includes("不计算总额和占比") && !raw.text.includes("%"));
  const single = read(data, { account: 2 });
  assert.equal(single.chart.currency, "unknown");
  assert.equal(single.chart.items[0]?.account, 2);
});

test("incomplete and zero portfolios never show weights, and selecting a complete account restores them", () => {
  for (const incomplete of [
    book("stock:b", row("B", null)),
    book("stock:b", row("B", "-1")),
    book("stock:b", row("B", "1"), row("B", "2")),
    book("stock:b", row("B", "10", null)),
    { ...book("stock:b"), holdingsImported: false },
  ]) {
    const data = snapshot(book("stock:a", row("A", "1")), incomplete);
    const { chart, text } = read(data);
    assert.equal(chart.total, null);
    assert.equal(chart.topThreePercent, null);
    assert.equal(chart.largestPercent, null);
    assert.ok(chart.items.every((item) => item.weightPercent === null));
    assert.ok(text.includes("不完整"));
    assert.equal(read(data, { account: 1 }).chart.total, "1");
  }
  const zero = read(snapshot(book("stock:a", row("A", "0"))));
  assert.equal(zero.chart.total, "0");
  assert.equal(zero.chart.largestPercent, null);
  assert.ok(zero.text.includes("无法计算占比"));
});

test("missing snapshots, empty scopes, invalid pages and out-of-range selections do not silently reset the chart", () => {
  const data = snapshot(book("stock:private", row("A", "1")));
  for (const query of [
    { account: 0 },
    { account: 2 },
    { account: 1.5 },
    { offset: 1 },
    { offset: -6 },
    { offset: 6 },
    { selected: 0 },
    { selected: 2 },
    { selected: Number.NaN },
    { currency: "unknown" },
    { currency: "secret-query" },
  ]) {
    const reply = buildAllocation(data, query);
    assert.equal(reply.allocationChart, undefined);
    assert.ok(reply.text.length > 0 && !reply.text.includes("secret-query"));
  }
  for (const empty of [
    { ...data, importedAt: null },
    snapshot(),
    snapshot(book("stock:empty")),
  ]) {
    const result = buildAllocation(empty);
    assert.equal(result.allocationChart, undefined);
    assert.ok(result.text.includes("没有"));
  }
});

test("chart and text hide unrelated costs, account labels, unsafe timestamps, credentials and control characters", () => {
  const data = snapshot(
    {
      ...book(
        "stock:privatebook",
        { ...row("privatebook", "9"), name: "隐私名称" },
        { ...row("AB\n\u0000C", "8"), name: "`股\u202e票`" },
        { ...row("D", "7"), name: "股".repeat(200) },
        { ...row("E", "6"), name: "SECRET TOKEN" },
        { ...row("F", "5"), name: "otherkey" }
      ),
      sourceAsOf: "password=do-not-publish",
    },
    book("fund:otherkey", row("UNRELATED", "10000"))
  );
  const answer = read({ ...data, source: "csv" }, { account: 1, selected: 1 });
  assert.ok(
    answer.text.includes("本地 CSV") && answer.text.includes("北京时间")
  );
  assert.ok(answer.text.includes("账本数据时点 未知"));
  assert.equal(answer.chart.items[0]?.symbol, "已隐藏");
  assert.equal(answer.chart.items[0]?.name, null);
  assert.equal(answer.chart.items[1]?.symbol, "ABC");
  assert.equal(answer.chart.items[1]?.name, "股票");
  assert.equal(answer.chart.items[2]?.name?.length, 160);
  for (const field of [
    "privatebook",
    "隐私名称",
    "otherkey",
    "unrelated",
    "378968.02",
    "782386.44",
    "token",
    "password",
    "do-not-publish",
  ]) {
    assert.ok(!JSON.stringify(answer).toLowerCase().includes(field));
  }
});
