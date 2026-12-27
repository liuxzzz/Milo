import assert from "node:assert/strict";
import test from "node:test";
import { type ReviewCharts, reviewChartsSchema } from "@milo/contracts";
import {
  ReviewFigures,
  reviewBars,
} from "../components/assistant-ui/review-figures";

type Chart = ReviewCharts[number];
const chart: Chart = {
  title: "期间盈亏贡献",
  currency: "账户 1 · 币种未知",
  count: 8,
  items: [
    { label: "甲", amount: "-20.0000" },
    { label: "乙", amount: "10.000" },
    { label: "丙", amount: "0.00" },
  ],
};

test("contribution bars share a zero line and keep the supplied precision and coverage", () => {
  const { bars, partial } = reviewBars(chart);
  assert.equal(partial, "共 8 项，仅显示其中 3 项");
  assert.deepEqual(
    bars.map(({ display }) => display),
    ["-20.0000", "+10.000", "0.00"]
  );
  assert.deepEqual(
    bars.map(({ style }) => style),
    [
      { left: "0%", width: "50%" },
      { left: "50%", width: "25%" },
      { left: "50%", width: "0%" },
    ]
  );
});

test("all-zero and duplicate labels have finite widths and unique keys", () => {
  const label = "证券".repeat(120);
  const { bars, partial } = reviewBars({
    ...chart,
    count: 2,
    items: [
      { label, amount: "0" },
      { label, amount: "0.000" },
    ],
  });
  assert.equal(partial, null);
  assert.equal(new Set(bars.map(({ key }) => key)).size, 2);
  for (const bar of bars) {
    assert.equal(bar.label, label);
    assert.deepEqual(bar.style, { left: "50%", width: "0%" });
  }
});

test("tiny values retain their relative scale and shares use the full percentage axis", () => {
  const { bars } = reviewBars({
    ...chart,
    items: [
      { label: "甲", amount: "2e-400" },
      { label: "乙", amount: "-1e-400" },
    ],
  });
  assert.equal(bars[0]?.display, "+2e-400");
  assert.deepEqual(bars[1]?.style, { left: "25%", width: "25%" });
  const shares = reviewBars({
    ...chart,
    title: "持仓占比",
    items: [{ label: "甲", amount: "12.500" }],
  });
  assert.equal(shares.bars[0]?.display, "12.500%");
  assert.deepEqual(shares.bars[0]?.style, { left: "0%", width: "12.5%" });
});

test("malformed metadata cannot draw a chart", () => {
  assert.ok(reviewChartsSchema.safeParse([chart]).success);
  assert.equal(ReviewFigures({ charts: [{ ...chart, items: [] }] }), null);
});

const comparison: Chart = {
  title: "两期盈亏贡献",
  currency: "账户 1 · CNY",
  count: 7,
  periods: [
    { start: "2026-12-01", end: "2026-12-04" },
    { start: "2026-12-07", end: "2026-12-11" },
  ],
  items: [
    { label: "甲", previous: "200.000", amount: "-100.00" },
    { label: "乙", previous: "-50.0", amount: "25.00" },
    { label: "丙", previous: "0.00", amount: "0" },
  ],
};

test("both periods and all securities use one scale without rounding the original amounts", () => {
  assert.ok(reviewChartsSchema.safeParse([chart, comparison]).success);
  const { bars, partial } = reviewBars(comparison);
  assert.equal(partial, "共 7 项，仅显示其中 3 项");
  assert.deepEqual(
    bars.map(({ previous, display }) => [previous?.display, display]),
    [
      ["+200.000", "-100.00"],
      ["-50.0", "+25.00"],
      ["0.00", "0"],
    ]
  );
  assert.deepEqual(
    bars.flatMap(({ previous, style }) => [previous?.style, style]),
    [
      { left: "50%", width: "50%" },
      { left: "25%", width: "25%" },
      { left: "37.5%", width: "12.5%" },
      { left: "50%", width: "6.25%" },
      { left: "50%", width: "0%" },
      { left: "50%", width: "0%" },
    ]
  );
});

test("a larger later loss sets the scale even for tiny values, and zero pairs have no length", () => {
  const { bars } = reviewBars({
    ...comparison,
    items: [{ label: "甲", previous: "1e-400", amount: "-4e-400" }],
  });
  assert.deepEqual(bars[0]?.previous?.style, { left: "50%", width: "12.5%" });
  assert.deepEqual(bars[0]?.style, { left: "0%", width: "50%" });
  const [zero] = reviewBars({
    ...comparison,
    items: [{ label: "乙", previous: "0.00", amount: "0.0" }],
  }).bars;
  assert.deepEqual(zero?.previous?.style, { left: "50%", width: "0%" });
  assert.deepEqual(zero?.style, zero?.previous?.style);
});

test("incomplete or overlapping comparisons and stray earlier amounts cannot draw a chart", () => {
  for (const input of [
    { ...comparison, periods: undefined },
    { ...comparison, items: chart.items },
    {
      ...comparison,
      periods: [
        { start: "2026-12-01", end: "2026-12-04" },
        { start: "2026-12-04", end: "2026-12-11" },
      ],
    },
    { ...chart, items: comparison.items },
  ]) {
    assert.equal(ReviewFigures({ charts: [input] }), null);
  }
});

const trend: Chart = {
  title: "多期盈亏贡献",
  currency: "账户 1 · CNY",
  count: 3,
  trendPeriods: [
    { start: "2026-09-01", end: "2026-09-30" },
    { start: "2026-10-01", end: "2026-10-31" },
    { start: "2026-11-01", end: "2026-11-30" },
  ],
  items: [
    {
      label: "R1 · 青山工业",
      series: ["10.000", "-80.25", "0.00"],
      amount: "0.00",
    },
    {
      label: "R2 · 海岸科技",
      series: ["40.125", "0", "0.123456789123456789"],
      amount: "0.123456789123456789",
    },
  ],
};

test("multi-period columns align dates and original precision across all periods and securities", () => {
  assert.ok(reviewChartsSchema.safeParse([chart, comparison, trend]).success);
  const { bars, partial } = reviewBars(trend);
  const [first, last] = bars;
  assert.equal(partial, "共 3 项，仅显示其中 2 项");
  assert.equal(first?.label, "R1 · 青山工业");
  assert.deepEqual(
    first?.series?.map(({ start, end }) => ({ start, end })),
    trend.trendPeriods
  );
  assert.deepEqual(
    first?.series?.map(({ number, display }) => [number, display]),
    [
      [1, "+10.000"],
      [2, "-80.25"],
      [3, "0.00"],
    ]
  );
  assert.deepEqual(first?.series?.[1]?.style, { bottom: "0%", height: "50%" });
  assert.deepEqual(first?.series?.[2]?.style, { bottom: "50%", height: "0%" });
  assert.deepEqual(last?.series?.[0]?.style, { bottom: "50%", height: "25%" });
  assert.equal(last?.series?.at(-1)?.display, "+0.123456789123456789");
  assert.equal(last?.display, last?.series?.at(-1)?.display);
});

test("twelve periods and zero-only series keep finite geometry", () => {
  const trendPeriods = Array.from({ length: 12 }, (_, i) => {
    const start = `2026-${String(i + 1).padStart(2, "0")}-01`;
    return { start, end: start };
  });
  const series = trendPeriods.map(() => "0.00");
  const sample = {
    ...trend,
    trendPeriods,
    items: [{ label: "R1", amount: "0.00", series }],
  };
  assert.ok(reviewChartsSchema.safeParse([sample]).success);
  const points = reviewBars(sample).bars[0]?.series;
  assert.equal(points?.length, 12);
  assert.equal(points?.at(-1)?.number, 12);
  for (const point of points ?? []) {
    assert.deepEqual(point.style, { bottom: "50%", height: "0%" });
  }
});

test("a missing or inconsistent series must not be plotted as a zero-filled trend", () => {
  for (const sample of [
    { ...trend, trendPeriods: undefined },
    { ...trend, trendPeriods: trend.trendPeriods?.slice(1) },
    { ...trend, trendPeriods: trend.trendPeriods?.slice().reverse() },
    { ...trend, items: chart.items },
    {
      ...trend,
      items: [{ label: "R1", series: ["1", "2", "3"], amount: "4" }],
    },
    {
      ...trend,
      items: [{ label: "R1", series: ["1", "2", "3", "4"], amount: "4" }],
    },
    {
      ...trend,
      items: [{ label: "R1", series: ["1", null, "3"], amount: "3" }],
    },
    { ...trend, periods: comparison.periods },
    { ...comparison, items: trend.items },
  ]) {
    assert.equal(ReviewFigures({ charts: [sample] }), null);
  }
});
