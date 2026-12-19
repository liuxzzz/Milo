import assert from "node:assert/strict";
import test from "node:test";
import { LedgerCsvError, parseTradeCsv, tradeCsvHeader } from "@milo/contracts";
import { attributeTrades, dayBefore, replayTrades } from "./trades.js";

function replay(...rows: string[]) {
  return replayTrades(
    parseTradeCsv([tradeCsvHeader.join(","), ...rows].join("\n"))
  );
}

test("adjacent windows reconcile at UTC calendar boundaries with same-day fills, fees and transfers", () => {
  assert.equal(dayBefore("2024-03-01"), "2024-02-29");
  assert.equal(dayBefore("2025-03-01"), "2025-02-28");
  assert.equal(dayBefore("2026-01-01"), "2025-12-31");
  const effects = replay(
    "t0,2025-12-31,甲,,,CNY,转入,,1000,,",
    "b0,2025-12-31,甲,A,,CNY,买入,10,10,,",
    "m0,2025-12-31,甲,A,,CNY,估值,,9,,",
    "t1,2026-01-01,甲,,,CNY,转入,,30,,",
    "b1,2026-01-01,甲,A,,CNY,买入,5,11,1,",
    "s1,2026-01-01,甲,A,,CNY,卖出,6,20,2,",
    "m1,2026-01-01,甲,A,,CNY,估值,,15,,",
    "s2,2026-01-02,甲,A,,CNY,卖出,9,12,,",
    "t2,2026-01-02,甲,,,CNY,转出,,50,,",
    "t3,2026-01-03,甲,,,CNY,转出,,90,,"
  );
  const first = "2026-01-01";
  const second = "2026-01-02";
  const [a] = attributeTrades(effects, { start: first, end: first });
  const [b] = attributeTrades(effects, { start: second, end: second });
  const [both] = attributeTrades(effects, { start: first, end: second });
  assert.ok(a?.profit && b?.profit && both?.profit);
  assert.equal(a.lines[0]?.openFloat?.toString(), "-10");
  assert.equal(a.lines[0]?.closeFloat?.toString(), "41.4");
  assert.equal(a.realized.toString(), "55.6");
  assert.equal(a.fees.toString(), "3");
  assert.equal(a.profit.toString(), "107");
  assert.equal(b.profit.toString(), "-27");
  assert.equal(b.lines[0]?.close.cost.toString(), "0");
  assert.equal(both.profit.toString(), "80");
  assert.ok(a.profit.plus(b.profit).eq(both.profit));
  assert.equal(both.netTransfer.toString(), "-20");
  const [stock] = attributeTrades(effects, {
    start: first,
    end: second,
    symbol: "A",
  });
  assert.ok(stock?.netTransfer.isZero());
  assert.ok(stock?.profit?.eq(both.profit));
});

test("an unchanged open position needs both exact marks even if the window has no trade, and zero is a valid mark", () => {
  const effects = replay(
    "b0,2024-02-28,甲,A,,CNY,买入,2,4,,",
    "m0,2024-02-29,甲,A,,CNY,估值,,4,,",
    "m1,2024-03-01,甲,A,,CNY,估值,,0,,",
    "m2,2024-03-03,甲,A,,CNY,估值,,2,,"
  );
  const [march1] = attributeTrades(effects, {
    start: "2024-03-01",
    end: "2024-03-01",
  });
  assert.equal(march1?.profit?.toString(), "-8");
  const [march2] = attributeTrades(effects, {
    start: "2024-03-02",
    end: "2024-03-02",
  });
  assert.equal(march2?.trades.length, 0);
  assert.equal(march2?.lines[0]?.openFloat?.toString(), "-8");
  assert.equal(march2?.lines[0]?.closeFloat, null);
  assert.equal(march2?.profit, null);
  const [march3] = attributeTrades(effects, {
    start: "2024-03-03",
    end: "2024-03-03",
  });
  assert.equal(march3?.lines[0]?.openFloat, null);
  assert.equal(march3?.lines[0]?.closeFloat?.toString(), "-4");
  assert.equal(march3?.profit, null);
});

test("marks, realized and missing values do not cross account or currency boundaries", () => {
  const effects = replay(
    "b1,2026-03-05,甲,A,,CNY,买入,1,10,,",
    "b2,2026-03-05,乙,A,,CNY,买入,1,10,,",
    "b3,2026-03-05,甲,A,,USD,买入,1,10,,",
    "m1,2026-03-06,甲,A,,CNY,估值,,11,,",
    "m2,2026-03-06,甲,A,,USD,估值,,8,,"
  );
  const range = { start: "2026-03-05", end: "2026-03-06" };
  const [cny, usd] = attributeTrades(effects, range);
  assert.equal(cny?.profit, null);
  assert.equal(usd?.profit?.toString(), "-2");
  const [filtered] = attributeTrades(effects, { ...range, account: "甲" });
  assert.equal(filtered?.profit?.toString(), "1");
});

test("invalid transfers, ambiguous chronology, duplicate marks and uncovered sales fail before publication", () => {
  const buy = "b,2026-01-01,甲,A,,CNY,买入,1,10,,";
  const mark = "m1,2026-01-02,甲,A,,CNY,估值,,12,,";
  for (const row of [
    "t,2026-01-02,甲,A,,CNY,转入,,10,,",
    "t,2026-01-02,甲,,,CNY,转出,1,10,,",
    "t,2026-01-02,甲,,,CNY,转出,,10,1,",
    "t,2026-01-02,甲,,,CNY,转入,,0,,",
    "s,2026-01-02,乙,A,,CNY,卖出,1,10,,",
    "s,2026-01-02,甲,A,,USD,卖出,1,10,,",
    "s,2026-01-02,甲,A,,CNY,卖出,1.0000000001,10,,",
    "s,2025-12-31,甲,A,,CNY,卖出,1,10,,",
    "m2,2026-01-02,甲,A,,CNY,估值,,12,,",
    "b,2026-01-02,甲,A,,CNY,买入,2,12,,",
  ]) {
    assert.throws(() => replay(buy, mark, row), LedgerCsvError);
  }
});

test("partial sales reconcile to the cent even when the moving average repeats", () => {
  const effects = replay(
    "b,2026-10-01,甲,A,,CNY,买入,11,10,1,",
    ...Array.from(
      { length: 11 },
      (_, i) => `s${i},2026-10-02,甲,A,,CNY,卖出,1,${i ? 10 : 11},0,`
    )
  );
  const [book] = attributeTrades(effects, {
    start: "2026-10-01",
    end: "2026-10-02",
  });
  assert.ok(book);
  assert.ok(book.realized.isZero());
  assert.ok(book.profit?.isZero());
  assert.ok(book.lines[0]?.settled.isZero());
});
