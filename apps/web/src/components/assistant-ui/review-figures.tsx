import { type ReviewCharts, reviewChartsSchema } from "@milo/contracts";
import { Decimal } from "@milo/domain";
import { cn } from "@/lib/utils";

type Chart = ReviewCharts[number];

function uniqueKey(copies: Map<string, number>, label: string) {
  const copy = (copies.get(label) ?? 0) + 1;
  copies.set(label, copy);
  return `${label}:${copy}`;
}

// Use the original amount for display. Only CSS geometry needs a JS number.
function measure(amount: string, peak: Decimal, shares: boolean) {
  const value = new Decimal(amount);
  const ratio =
    peak.gt(0) && peak.isFinite() ? value.abs().div(peak).toNumber() : 0;
  const width = Math.min(1, ratio) * (shares ? 100 : 50);
  const left = shares ? 0 : 50 - (value.lt(0) ? width : 0);
  const sign = !shares && value.gt(0) ? "+" : "";
  return {
    display: `${sign}${amount}${shares ? "%" : ""}`,
    negative: value.lt(0),
    signed: !(shares || value.isZero()),
    style: { left: `${left}%`, width: `${width}%` },
  };
}

export function reviewBars(chart: Chart) {
  const shares = chart.title === "持仓占比";
  const amounts = chart.items.flatMap(
    ({ previous, amount, series }) =>
      series ?? (previous === undefined ? [amount] : [previous, amount])
  );
  const peak = shares
    ? new Decimal(100)
    : Decimal.max(...amounts.map((amount) => new Decimal(amount).abs()));
  const copies = new Map<string, number>();
  const bars = chart.items.map(({ label, amount, previous, series }) => ({
    key: uniqueKey(copies, label),
    label,
    ...measure(amount, peak, shares),
    previous:
      previous === undefined ? undefined : measure(previous, peak, shares),
    series: chart.trendPeriods?.flatMap((period, index) => {
      const value = series?.[index];
      if (value === undefined) {
        return [];
      }
      const point = measure(value, peak, false);
      return [
        {
          ...period,
          number: index + 1,
          display: point.display,
          negative: point.negative,
          signed: point.signed,
          style: { bottom: point.style.left, height: point.style.width },
        },
      ];
    }),
  }));
  const partial =
    chart.count > bars.length
      ? `共 ${chart.count} 项，仅显示其中 ${bars.length} 项`
      : null;
  return { bars, shares, partial };
}

type Bar = ReturnType<typeof reviewBars>["bars"][number];
type Points = NonNullable<Bar["series"]>;

function DateSpan({ start, end }: { start: string; end: string }) {
  return (
    <span className="min-w-0 wrap-anywhere">
      <time className="font-mono" dateTime={start}>
        {start}
      </time>
      {start !== end && (
        <>
          {" "}
          至{" "}
          <time className="font-mono" dateTime={end}>
            {end}
          </time>
        </>
      )}
    </span>
  );
}

function TrendColumns({ points }: { points: Points }) {
  return (
    <div
      aria-hidden
      className="text-muted-foreground mt-3 grid grid-cols-[1rem_minmax(0,1fr)] items-center pb-5 font-mono text-xs tabular-nums"
    >
      <span>0</span>
      <div className="relative grid h-16 auto-cols-fr grid-flow-col">
        <span className="bg-foreground/50 absolute inset-x-0 top-1/2 h-px" />
        {points.map(({ start, number, negative, style }) => (
          <span className="relative min-w-0" key={start}>
            <span
              className={cn(
                "absolute inset-x-0 mx-auto w-3/5 max-w-6",
                negative ? "bg-muted-foreground" : "bg-foreground"
              )}
              style={style}
            />
            <span className="absolute inset-x-0 top-full mt-1 text-center">
              {number}
            </span>
          </span>
        ))}
      </div>
    </div>
  );
}

function Amount({
  value,
}: {
  value: Pick<Bar, "display" | "negative" | "signed">;
}) {
  return (
    <>
      {value.signed === true && (
        <span className="sr-only">{value.negative ? "亏损" : "盈利"}</span>
      )}
      <bdi>{value.display}</bdi>
    </>
  );
}

function TrendItem({ bar, points }: { bar: Bar; points: Points }) {
  return (
    <div className="min-w-0 border-t pt-3">
      <dt className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="min-w-0 wrap-anywhere">{bar.label}</span>
        <span className="ml-auto min-w-0 text-right text-[13px] wrap-anywhere">
          <span className="text-muted-foreground">末期 </span>
          <span className="font-mono tabular-nums">
            <Amount value={bar} />
          </span>
        </span>
      </dt>
      <dd>
        <TrendColumns points={points} />
        <details>
          <summary className="text-muted-foreground hover:text-foreground focus-visible:outline-ring min-h-11 cursor-pointer rounded-sm py-3 text-[13px] leading-5 focus-visible:outline-2 focus-visible:outline-offset-2">
            <span className="sr-only">{bar.label} </span>逐期日期与金额
          </summary>
          <ol className="divide-y text-[13px] tabular-nums">
            {points.map((point) => (
              <li
                className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1 py-2 sm:grid-cols-[auto_auto_minmax(0,1fr)]"
                key={point.start}
              >
                <span>第 {point.number} 期</span>
                <span className="text-muted-foreground col-span-2 row-start-2 text-xs sm:col-span-1 sm:col-start-2 sm:row-start-1">
                  <DateSpan end={point.end} start={point.start} />
                </span>
                <span className="min-w-0 text-right font-mono wrap-anywhere">
                  <Amount value={point} />
                </span>
              </li>
            ))}
          </ol>
        </details>
      </dd>
    </div>
  );
}

// The axis and each pair reserve the same space for period labels and amounts.
const pairedGrid =
  "grid grid-cols-[1.5rem_minmax(0,1fr)_min(36%,8rem)] items-center gap-x-2";

function BarRow({
  bar,
  period,
  shares = false,
}: {
  bar: ReturnType<typeof measure>;
  period?: "前期" | "后期";
  shares?: boolean;
}) {
  return (
    <dd className={period ? pairedGrid : "ml-auto min-w-0"}>
      {period !== undefined && (
        <span className="text-muted-foreground text-xs">{period}</span>
      )}
      <span
        aria-hidden
        className={
          period
            ? "relative flex items-center self-stretch"
            : "absolute inset-x-0 bottom-0"
        }
      >
        <span className="bg-secondary relative block h-1.5 w-full">
          <span
            className={cn(
              "absolute inset-y-0",
              bar.negative ? "bg-muted-foreground" : "bg-foreground"
            )}
            style={bar.style}
          />
        </span>
        {!shares && (
          <span
            className={cn(
              "bg-foreground/70 absolute left-1/2 w-px",
              period ? "inset-y-0" : "-inset-y-0.5"
            )}
          />
        )}
      </span>
      <span className="block min-w-0 text-right font-mono text-[13px] leading-5 wrap-anywhere tabular-nums">
        <Amount value={bar} />
      </span>
    </dd>
  );
}

function ChartBody({
  bars,
  shares,
  chart,
}: {
  bars: Bar[];
  shares: boolean;
  chart: Chart;
}) {
  if (chart.trendPeriods) {
    const count = chart.trendPeriods.length;
    return (
      <dl className="mt-3">
        {bars.map(
          (bar) =>
            bar.series?.length === count && (
              <TrendItem bar={bar} key={bar.key} points={bar.series} />
            )
        )}
      </dl>
    );
  }
  return (
    <>
      <div
        aria-hidden
        className={cn(
          "text-muted-foreground mt-3 border-t pt-3 text-xs",
          chart.periods && pairedGrid
        )}
      >
        <div className="col-start-2 flex justify-between">
          <span>{shares ? "0%" : "亏损"}</span>
          {!shares && <span className="font-mono">0</span>}
          <span>{shares ? "100%" : "盈利"}</span>
        </div>
      </div>
      <dl className="mt-2 space-y-3">
        {bars.map((bar) =>
          bar.previous ? (
            <div key={bar.key}>
              <dt className="mb-1 wrap-anywhere">{bar.label}</dt>
              <BarRow bar={bar.previous} period="前期" />
              <BarRow bar={bar} period="后期" />
            </div>
          ) : (
            <div
              className="relative flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 pb-3"
              key={bar.key}
            >
              <dt className="min-w-0 wrap-anywhere">{bar.label}</dt>
              <BarRow bar={bar} shares={shares} />
            </div>
          )
        )}
      </dl>
    </>
  );
}

function Figure({ chart }: { chart: Chart }) {
  const { bars, shares, partial } = reviewBars(chart);
  const first = chart.trendPeriods?.[0];
  const last = chart.trendPeriods?.at(-1);
  return (
    <figure className="bg-sheet mt-4 min-w-0 rounded-xl border p-4 text-sm sm:p-5">
      <figcaption>
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <span className="font-medium">{chart.title}</span>
          <span className="text-muted-foreground text-[13px] wrap-anywhere">
            {chart.currency}
          </span>
        </div>
        {chart.periods !== undefined && (
          <div className="text-muted-foreground mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs">
            {chart.periods.map(({ start, end }, index) => (
              <span className="min-w-0 wrap-anywhere" key={start}>
                {index === 0 ? "前期" : "后期"}{" "}
                <DateSpan end={end} start={start} />
              </span>
            ))}
          </div>
        )}
        {first !== undefined && last !== undefined && (
          <div className="text-muted-foreground mt-2 text-xs leading-5">
            共 {chart.trendPeriods?.length} 期 ·{" "}
            <DateSpan end={last.end} start={first.start} />
            <p>从左到右按期排列，零线上方为盈利，下方为亏损。</p>
          </div>
        )}
      </figcaption>
      <ChartBody bars={bars} chart={chart} shares={shares} />
      {partial !== null && (
        <p className="text-muted-foreground mt-4 text-xs">{partial}</p>
      )}
    </figure>
  );
}

export function ReviewFigures({ charts }: { charts: unknown }) {
  const result = reviewChartsSchema.safeParse(charts);
  const copies = new Map<string, number>();
  return result.success
    ? result.data.map((chart) => (
        <Figure
          chart={chart}
          key={uniqueKey(copies, `${chart.title}:${chart.currency}`)}
        />
      ))
    : null;
}
