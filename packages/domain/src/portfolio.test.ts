import assert from "node:assert/strict";
import test from "node:test";
import type {
  LedgerAccount,
  LedgerAccountList,
  LedgerHolding,
} from "@milo/contracts";
import { Decimal } from "decimal.js";
import { analyzePortfolio, simulatePortfolio } from "./portfolio.js";
import {
  formatPortfolioHolding,
  formatPortfolioReport,
  formatPortfolioScenario,
} from "./portfolio-text.js";

function row(
  symbol: string,
  marketValue: string | null,
  costBasis?: string,
  quantity: string | null = "1",
  currency = "CNY"
): LedgerHolding {
  return { currency, marketValue, quantity, symbol, costBasis, name: null };
}

function account(
  holdings: LedgerHolding[],
  externalId = "csv:private"
): LedgerAccount {
  return {
    name: "private name",
    externalId,
    currency: "CNY",
    holdingsImported: true,
    sourceAsOf: "2026-01-10",
    holdings,
  };
}

function snapshot(...accounts: LedgerAccount[]): LedgerAccountList {
  return { source: "csv", importedAt: "2026-01-11T01:00:00Z", accounts };
}

function prior(...accounts: LedgerAccount[]) {
  return { ...snapshot(...accounts), importedAt: "2026-01-10T01:00:00Z" };
}

test("combines repeated tickers across accounts using exact decimals and separates currencies", () => {
  const report = analyzePortfolio(
    snapshot(
      account([
        row("a", "0.1", "0.08"),
        row("B", "0.2", "0.25"),
        row("A", "12", "0", "1", "USD"),
      ]),
      account([row("A", "0.2", "0.12", "0.5", "cny")], "csv:other")
    )
  );
  const [cny, usd] = report.groups;
  assert.equal(cny?.total, "0.5");
  assert.equal(cny?.profit, "0.05");
  assert.equal(cny?.profitPercent, "11.11");
  assert.equal(cny?.positions[0]?.weightPercent, "60.00");
  assert.equal(cny?.positions[0]?.quantity, "1.5");
  assert.deepEqual(
    cny?.ranked.map((item) => item.profit),
    ["0.1", "-0.05"]
  );
  assert.equal(usd?.total, "12");
  assert.equal(usd?.profitPercent, null);
  const holding = formatPortfolioHolding(report, "a");
  assert.ok(holding.includes("CNY") && holding.includes("USD"));
  assert.ok(holding.includes("持仓总成本 0.2，浮动盈亏 +0.1"));
  assert.ok(!holding.includes("0.25"));
  assert.ok(
    formatPortfolioReport(report, "risk").includes("减少 0.03（6.00%）")
  );
  assert.ok(
    formatPortfolioReport(report, "profit").includes("市值 0.3 − 总成本 0.2")
  );
  assert.ok(formatPortfolioReport(report, "positions").includes("数量 1.5"));
  assert.ok(formatPortfolioReport(report).includes("账本数据时点 2026-01-10"));
  assert.ok(!JSON.stringify(report).includes("private"));
});

test("a stock and fund with identical codes remain distinct, and a scenario must select exactly one", () => {
  const report = analyzePortfolio({
    ...snapshot(
      account([row("000001", "120")], "fund_key:private"),
      account([row("000001", "80")], "fund:private")
    ),
    source: "ths",
  });
  assert.equal(report.groups[0]?.positions.length, 2);
  assert.ok(formatPortfolioReport(report).includes("同花顺投资记账本"));
  assert.ok(
    (
      simulatePortfolio(report, { instrument: "000001", targetPercent: "20" })
        .error ?? ""
    ).includes("匹配到多项")
  );
});

test("incomplete, duplicate, short or invalid rows cannot establish a denominator or a scenario", () => {
  for (const extra of [
    row("A", "2"),
    row("C", "-1"),
    row("C", "1", "2", "-2"),
    row("C", null),
    row("C", "NaN"),
    { ...row("C", "20"), currency: null },
  ]) {
    const report = analyzePortfolio(snapshot(account([row("A", "10"), extra])));
    assert.equal(report.groups[0]?.total, null);
    assert.equal(report.groups[0]?.topThreePercent, null);
    assert.ok(
      simulatePortfolio(report, { instrument: "A", targetPercent: "10" }).error
    );
  }
  const partial = analyzePortfolio(
    snapshot(account([row("A", "2", "1"), row("B", "3")]))
  );
  assert.equal(partial.groups[0]?.total, "5");
  assert.equal(partial.groups[0]?.profit, null);
  assert.ok(formatPortfolioReport(partial, "profit").includes("可核算 1/2 项"));
  const zero = analyzePortfolio(snapshot(account([row("A", "0")])));
  assert.equal(zero.groups[0]?.topThreePercent, null);
  assert.ok(
    simulatePortfolio(zero, { instrument: "A", targetPercent: "0" }).error
  );
});

test("quantity and unit value effects reconcile, and entering, absent and missing rows remain separate", () => {
  const report = analyzePortfolio(
    snapshot(
      account([
        row("A", "180", undefined, "15"),
        row("B", "40"),
        row("C", "10", undefined, null),
        row("D", "10", undefined, "4"),
      ])
    ),
    prior(
      account([
        row("A", "100", undefined, "10"),
        row("X", "30"),
        row("C", "20"),
        row("D", "10", undefined, "3"),
        row("F", "35", undefined, "1", "USD"),
      ])
    )
  );
  assert.equal(report.comparisonIssue, null);
  const [cny, usd] = report.changes;
  assert.equal(cny?.delta, "80");
  assert.equal(usd?.delta, "-35");
  assert.equal(cny?.positions[0]?.quantityEffect, "50");
  assert.equal(cny?.positions[0]?.unitValueEffect, "30");
  assert.equal(cny?.positions[1]?.quantityEffect, null);
  assert.equal(cny?.positions[2]?.unitValueEffect, null);
  assert.equal(cny?.positions[3]?.quantityEffect, null);
  const sameValue = cny?.positions[4];
  assert.ok(sameValue?.quantityEffect && sameValue.unitValueEffect);
  assert.ok(
    new Decimal(sameValue.quantityEffect)
      .plus(sameValue.unitValueEffect)
      .isZero()
  );
  const text = formatPortfolioReport(report, "changes");
  assert.ok(text.includes("本次未见"));
  assert.ok(text.includes("本次新增"));
  assert.ok(text.includes("数据不足，无法分解"));
  assert.ok(text.includes("市值差不能代表投资收益"));
});

test("no speculative comparison when import source, dates or account scope are incompatible", () => {
  const book = account([row("A", "2")]);
  const now = snapshot(book);
  for (const previous of [
    undefined,
    now,
    { ...prior(book), source: "ths" as const },
    prior(account([], "csv:other")),
    prior({ ...book, sourceAsOf: "2026-01-12" }),
    prior({ ...book, holdingsImported: false }),
  ]) {
    const result = analyzePortfolio(now, previous);
    assert.ok(result.comparisonIssue);
    assert.deepEqual(result.changes, []);
  }
  const empty = analyzePortfolio({ accounts: [], importedAt: null });
  assert.ok(formatPortfolioReport(empty).includes("还没有持仓快照"));
});

test("sales leave cash and re-rank the largest positions, increases are funded pro rata, and the report is immutable", () => {
  const report = analyzePortfolio(
    snapshot(
      account([
        { ...row("A", "40"), name: "甲公司" },
        row("B", "30"),
        row("C", "20"),
        row("D", "10"),
        row("A", "500", undefined, "2", "USD"),
      ])
    )
  );
  const before = JSON.stringify(report);
  const sale = simulatePortfolio(report, {
    instrument: "甲公司",
    targetPercent: "5",
  });
  assert.equal(sale.error, null);
  assert.equal(sale.topThreeBefore, "90.00");
  assert.equal(sale.topThreeAfter, "60.00");
  assert.equal(sale.cash, "35");
  assert.ok(formatPortfolioScenario(sale).includes("假设情景"));
  assert.ok(formatPortfolioScenario(sale).includes("现金为 35 CNY"));
  const increase = simulatePortfolio(report, {
    instrument: "a",
    currency: "CNY",
    targetPercent: "70",
  });
  assert.equal(increase.error, null);
  assert.equal(increase.topThreeAfter, "95.00");
  assert.equal(increase.cash, "0");
  assert.ok(
    formatPortfolioScenario(increase).includes("其余同币种持仓按市值比例转出")
  );
  for (const targetPercent of [
    "-10",
    "01",
    "00.10",
    "1e1",
    "+10",
    "100.0001",
    "80%",
    "0.00001",
    "NaN",
    "",
  ]) {
    assert.ok(
      simulatePortfolio(report, { instrument: "B", targetPercent }).error
    );
  }
  assert.ok(
    simulatePortfolio(report, { instrument: "A", targetPercent: "5" }).error
  );
  assert.equal(JSON.stringify(report), before);
});

test("targeting the exact current weight is neutral and never an increase or a reduction", () => {
  const report = analyzePortfolio(
    snapshot(account([row("A", "1"), row("B", "3")]))
  );
  const request = { instrument: "A", targetPercent: "25" };
  const same = simulatePortfolio(report, request);
  assert.equal(same.error, null);
  assert.equal(same.delta, "0");
  assert.equal(same.cash, "0");
  assert.equal(same.topThreeAfter, "100.00");
  for (const direction of ["up", "down"] as const) {
    assert.ok(simulatePortfolio(report, { ...request, direction }).error);
  }
});

test("re-ranking retains an exact half-cent percentage even with a recurring funding ratio", () => {
  const report = analyzePortfolio(
    snapshot(
      account([row("A", "28"), row("B", "33"), row("C", "21"), row("D", "18")])
    )
  );
  const adjusted = simulatePortfolio(report, {
    instrument: "A",
    targetPercent: "33.34",
  });
  // 33.34 + (33 + 21) * 66.66 / 72 = 83.335.
  assert.equal(adjusted.error, null);
  assert.equal(adjusted.topThreeAfter, "83.34");
});

test("long chat responses are bounded and imported Markdown cannot forge a link", () => {
  const lots = Array.from({ length: 100 }, (_, i) => ({
    ...row("A", "1", undefined, "1", `T${i}`),
    name: "[伪造链接](/api/ledger/connect)\n###",
  }));
  const text = formatPortfolioReport(analyzePortfolio(snapshot(account(lots))));
  assert.ok(text.length <= 4000);
  assert.ok(text.includes("部分记录"));
  assert.ok(!(text.includes("](") || text.includes("###")));
});

test("quantity-only changes preserve the full CSV precision and never invent a unit value change", () => {
  const result = analyzePortfolio(
    snapshot(account([row("A", "2.246913578246913578", undefined, "2")])),
    prior(account([row("A", "1.123456789123456789", undefined, "1")]))
  );
  assert.equal(result.changes[0]?.positions[0]?.unitValueEffect, "0");
});

test("unchanged holdings can gain or lose weight solely because the denominator changed in their own currency", () => {
  const usd = row("A", "100", undefined, "5", "USD");
  const a = row("A", "100", undefined, "10");
  const report = analyzePortfolio(
    snapshot(account([a, row("B", "300"), usd])),
    prior(account([a, row("B", "100"), usd]))
  );
  const [cny, dollars] = report.changes;
  const item = cny?.positions.find((entry) => entry.now?.symbol === "A");
  assert.equal(item?.delta, "0");
  assert.equal(item?.weightDelta, "-25");
  assert.equal(dollars?.positions.length, 0);
  const text = formatPortfolioReport(report, "changes");
  assert.ok(text.includes("仓位 50.00% → 25.00%（-25.00 个百分点）"));
  assert.ok(text.includes("仓位 50.00% → 75.00%（+25.00 个百分点）"));
});

test("only complete positive denominators support an inferred zero weight for absent tickers", () => {
  const result = analyzePortfolio(
    snapshot(account([row("A", "90"), row("NEW", "10")])),
    prior(account([row("A", "90"), row("OLD", "10")]))
  );
  const text = formatPortfolioReport(result, "changes");
  assert.ok(text.includes("0.00% → 10.00%（+10.00 个百分点）"));
  assert.ok(text.includes("10.00% → 0.00%（-10.00 个百分点）"));
  for (const missing of [[], [row("A", null)], [row("A", "0")]]) {
    const partial = analyzePortfolio(
      snapshot(account([row("NEW", "10")])),
      prior(account(missing))
    );
    const change = partial.changes[0]?.positions.find(
      (entry) => entry.now?.symbol === "NEW"
    );
    assert.equal(change?.weightDelta, null);
    assert.ok(
      formatPortfolioReport(partial, "changes").includes(
        "仓位 无法计算 → 100.00%"
      )
    );
  }
});

test("tiny changes remain detectable when both displayed weights round to the same percentage", () => {
  const report = analyzePortfolio(
    snapshot(account([row("A", "100"), row("B", "100.001")])),
    prior(account([row("A", "100"), row("B", "100")]))
  );
  const text = formatPortfolioReport(report, "changes");
  assert.ok(text.includes("降幅不足 0.01 个百分点"));
  assert.ok(text.includes("升幅不足 0.01 个百分点"));
});
