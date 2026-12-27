"use client";

import { reviewCurvesSchema } from "@milo/contracts";
import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent,
  type MouseEvent,
  memo,
  useCallback,
  useMemo,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  type Curve,
  type CurveAction,
  type CurvePlot,
  curvePlot,
  drawdownTopics,
  locateDay,
  type Metric,
  metricLabel,
} from "./curve-ui";

type Point = CurvePlot["rows"][number];
type Ask = CurveAction["ask"] | undefined;
const marks = {
  peak: { text: "峰值", style: "rounded-full bg-foreground" },
  trough: { text: "谷底", style: "bg-destructive" },
  recovery: { text: "收复", style: "rotate-45 bg-success" },
};
const markKeys = ["peak", "trough", "recovery"] as const;

function Mark({ name }: { name: keyof typeof marks }) {
  return (
    <span
      aria-hidden
      className={cn(
        "ring-sheet inline-block size-2 shrink-0 ring-2",
        marks[name].style
      )}
    />
  );
}

// Keep the potentially long polyline unchanged while the cursor moves.
const ReturnLine = memo(function Line({ plot }: { plot: CurvePlot }) {
  const { peak, trough } = plot;
  return (
    <div aria-hidden className="absolute inset-0">
      {peak !== undefined && trough !== undefined && (
        <span
          className="bg-destructive/6 absolute inset-y-0"
          style={{ left: `${peak.x}%`, width: `${trough.x - peak.x}%` }}
        />
      )}
      {plot.ticks.map(({ y, text }) => (
        <div
          className={cn(
            "absolute inset-x-0 border-t",
            text === "0%" ? "border-foreground/35" : "border-dashed"
          )}
          key={y}
          style={{ top: `${y}%` }}
        >
          <span className="text-muted-foreground absolute right-full mr-2 -translate-y-1/2 font-mono text-xs whitespace-nowrap">
            {text}
          </span>
        </div>
      ))}
      <svg
        className="text-foreground absolute inset-0 size-full overflow-visible"
        preserveAspectRatio="none"
        viewBox="0 0 100 100"
      >
        <title>按实际记录日期绘制的净值收益率</title>
        <polyline
          fill="none"
          points={plot.line}
          stroke="currentColor"
          strokeLinejoin="round"
          strokeWidth="1.75"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      {markKeys.map((key) => {
        const point = plot[key];
        return point ? (
          <span
            className="absolute flex -translate-x-1/2 -translate-y-1/2"
            key={key}
            style={{ left: `${point.x}%`, top: `${point.y}%` }}
          >
            <Mark name={key} />
          </span>
        ) : null;
      })}
    </div>
  );
});

interface Cursor {
  date: string;
  plot: CurvePlot;
  select: (date: string) => void;
}

function ReturnGraph({ plot, date, select }: Cursor) {
  const day = (Date.parse(date) - plot.first) / 86_400_000;
  const { exact, previous, next } = locateDay(plot, day);
  const move = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const { nearest } = locateDay(plot, event.currentTarget.valueAsNumber);
      if (nearest) {
        select(nearest.date);
      }
    },
    [plot, select]
  );
  const navigate = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      const { key } = event;
      if (key === "ArrowLeft" || key === "ArrowDown") {
        event.preventDefault();
        if (previous) {
          select(previous.date);
        }
      }
      if (key === "ArrowRight" || key === "ArrowUp") {
        event.preventDefault();
        if (next) {
          select(next.date);
        }
      }
    },
    [next, previous, select]
  );
  const left = `${(day / plot.span) * 100}%`;
  const label = exact
    ? `${date}，收益率 ${metricLabel("净值收益率", exact.returnPct).compact}，回撤 ${metricLabel("回撤", exact.drawdownPct).compact}`
    : `${date}，无净值记录`;
  return (
    <div className="mt-6 mr-2 ml-[4.5rem]">
      <div className="focus-within:outline-ring relative h-36 rounded-sm focus-within:outline-2 focus-within:outline-offset-4 sm:h-44">
        <ReturnLine plot={plot} />
        <span
          aria-hidden
          className="border-foreground/60 absolute inset-y-0 border-l border-dashed"
          style={{ left }}
        />
        {exact !== undefined && (
          <span
            aria-hidden
            className="border-foreground absolute size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2"
            style={{ left, top: `${exact.y}%` }}
          />
        )}
        <input
          aria-label="选择收益曲线日期，方向键切换净值记录"
          aria-valuetext={label}
          className="absolute inset-0 size-full cursor-crosshair touch-pan-y opacity-0"
          max={plot.span}
          min={0}
          onChange={move}
          onKeyDown={navigate}
          step={1}
          type="range"
          value={day}
        />
      </div>
      <div className="text-muted-foreground mt-2.5 flex flex-wrap justify-between gap-1 font-mono text-xs">
        <span>{plot.rows[0]?.date}</span>
        <span>{plot.rows.at(-1)?.date}</span>
      </div>
    </div>
  );
}

function TurningPoints({ plot, date, select }: Cursor) {
  const jump = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => select(event.currentTarget.value),
    [select]
  );
  if (!plot.trough) {
    return (
      <p className="text-muted-foreground mt-4 text-[13px]">
        这段记录没有发生回撤。
      </p>
    );
  }
  return (
    <div className="mt-4 grid grid-cols-3 gap-1.5">
      {markKeys.map((key) => {
        const point = plot[key];
        const title = marks[key].text;
        return point ? (
          <Button
            aria-label={`查看${title}日 ${point.date}`}
            aria-pressed={date === point.date}
            className="bg-secondary/60 aria-pressed:ring-foreground/50 h-auto min-w-0 flex-col gap-1 px-0 py-2 text-xs whitespace-normal aria-pressed:ring-1"
            key={key}
            onClick={jump}
            type="button"
            value={point.date}
            variant="ghost"
          >
            <span className="flex items-center gap-2">
              <Mark name={key} />
              {title}
            </span>
            <span className="font-mono">{point.date}</span>
          </Button>
        ) : (
          <span
            className="text-muted-foreground flex items-center justify-center text-xs"
            key={key}
          >
            尚未收复
          </span>
        );
      })}
    </div>
  );
}

function DatePicker({ plot, date, select }: Cursor) {
  const { previous, next } = locateDay(
    plot,
    (Date.parse(date) - plot.first) / 86_400_000
  );
  const first = plot.rows[0]?.date;
  const last = plot.rows.at(-1)?.date;
  const change = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const { value } = event.currentTarget;
      if (first && last && value >= first && value <= last) {
        select(value);
      }
    },
    [first, last, select]
  );
  const jump = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => select(event.currentTarget.value),
    [select]
  );
  return (
    <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] gap-2">
      <Button
        aria-label="上一条净值记录"
        className="size-11"
        disabled={!previous}
        onClick={jump}
        size="icon"
        type="button"
        value={previous?.date}
        variant="ghost"
      >
        <ChevronLeft aria-hidden />
      </Button>
      <Input
        aria-label="查看净值日期"
        className="mx-auto h-11 max-w-52 px-1.5 text-center font-mono shadow-none"
        max={last}
        min={first}
        onChange={change}
        type="date"
        value={date}
      />
      <Button
        aria-label="下一条净值记录"
        className="size-11"
        disabled={!next}
        onClick={jump}
        size="icon"
        type="button"
        value={next?.date}
        variant="ghost"
      >
        <ChevronRight aria-hidden />
      </Button>
    </div>
  );
}

const dayTopics = ["收益归因", "交易流水"] as const;
const topicLabels = {
  收益归因: "当日收益归因",
  交易流水: "当日交易流水",
  回撤期间的收益归因: "回撤归因",
  回撤期间的逐日归因: "逐日归因",
  回撤期间的交易流水: "回撤流水",
  谷底当天的盈亏日历: "谷底日历",
};

export function CurveQueries({
  account,
  date,
  ask,
}: {
  account: number;
  date?: string;
  ask: NonNullable<Ask>;
}) {
  const follow = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      const topic = event.currentTarget.value;
      if (date && (topic === "收益归因" || topic === "交易流水")) {
        ask({ account, date, topic });
      } else if (!date) {
        const choice = drawdownTopics.find((value) => value === topic);
        if (choice) {
          ask({ account, topic: choice });
        }
      }
    },
    [account, ask, date]
  );
  const topics = date ? dayTopics : drawdownTopics;
  return (
    <div
      className={cn(
        "grid min-w-0 grid-cols-2 gap-1.5",
        !date && "@sm:grid-cols-4"
      )}
    >
      {topics.map((topic) => (
        <Button
          aria-label={`查看账户${account} ${date ? `${date} 的` : ""}${topic}`}
          className="h-auto min-h-11 min-w-0 px-1.5 text-[13px] whitespace-normal shadow-none"
          key={topic}
          onClick={follow}
          type="button"
          value={topic}
          variant="outline"
        >
          {topicLabels[topic]}
        </Button>
      ))}
    </div>
  );
}

export function Reading({ metric, value }: { metric: Metric; value: string }) {
  const { compact, full } = metricLabel(metric, value);
  return compact === full ? (
    <bdi>{full}</bdi>
  ) : (
    <details>
      <summary
        className="focus-visible:outline-ring cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2"
        title="展开查看完整数值"
      >
        <span className="sr-only">展开查看{metric}完整数值，</span>
        {compact}
      </summary>
      <bdi className="text-muted-foreground mt-1 block text-xs leading-5">
        {full}
      </bdi>
    </details>
  );
}

function DailyValues({
  point,
  date,
}: {
  point: Point | undefined;
  date: string;
}) {
  return (
    <div aria-atomic="true" aria-live="polite" className="mt-3">
      <span className="sr-only">{date}</span>
      {point ? (
        <>
          {point.initial === true && (
            <p className="text-muted-foreground mb-2 text-xs">
              期初参考点，不在所选查询区间内。
            </p>
          )}
          <dl className="space-y-1 text-[13px] leading-5">
            {(
              [
                ["原始净值指数", point.netValue],
                ["净值收益率", point.returnPct],
                ["回撤", point.drawdownPct],
              ] as const
            ).map(([label, value]) => (
              <div
                className="grid grid-cols-[auto_minmax(0,1fr)] gap-3"
                key={label}
              >
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="text-right font-mono wrap-anywhere">
                  <Reading metric={label} value={value} />
                </dd>
              </div>
            ))}
          </dl>
        </>
      ) : (
        <p className="text-muted-foreground text-[13px]">
          这一天没有净值记录。可用左右箭头查看相邻记录。
        </p>
      )}
    </div>
  );
}

function AccountCurve({ curve, ask }: { curve: Curve; ask: Ask }) {
  const plot = useMemo(() => curvePlot(curve), [curve]);
  const { start, end, account, kind, currency, maxDrawdownPct, drawdown } =
    curve;
  const [first] = plot.rows;
  const last = plot.rows.at(-1);
  const [selected, select] = useState<string | null>(null);
  if (!(first && last)) {
    return null;
  }
  const date = selected ?? last.date;
  const { exact } = locateDay(
    plot,
    (Date.parse(date) - plot.first) / 86_400_000
  );
  return (
    <figure className="bg-sheet @container mt-4 min-w-0 rounded-xl border p-3.5 text-sm wrap-anywhere tabular-nums sm:p-5">
      <figcaption>
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <span className="font-medium">收益曲线</span>
          <span className="text-muted-foreground text-[13px]">
            账户 {account} · {kind === "stock" ? "股票" : "基金"} ·{" "}
            {currency ?? "币种未知"}
          </span>
        </div>
        <p className="text-muted-foreground mt-1 text-xs leading-5">
          <time className="font-mono" dateTime={start}>
            {start}
          </time>{" "}
          至{" "}
          <time className="font-mono" dateTime={end}>
            {end}
          </time>
        </p>
        <dl className="mt-3 grid grid-cols-2 gap-3 border-t pt-3">
          <div>
            <dt className="text-muted-foreground text-xs">末次净值收益率</dt>
            <dd className="mt-1 font-mono text-lg tracking-tight">
              <Reading metric="净值收益率" value={last.returnPct} />
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground text-xs">最大回撤</dt>
            <dd className="mt-1 font-mono text-lg tracking-tight">
              <Reading metric="回撤" value={maxDrawdownPct} />
            </dd>
          </div>
        </dl>
      </figcaption>
      <ReturnGraph date={date} plot={plot} select={select} />
      <p className="text-muted-foreground mt-3 text-xs leading-5">
        {first.initial
          ? `以 ${first.date} 期初净值为基准。`
          : "以首个净值为基准。"}
        折线连接 {plot.rows.length} 个净值点，可拖动查看。
      </p>
      <TurningPoints date={date} plot={plot} select={select} />
      {ask !== undefined && drawdown !== null && (
        <div className="mt-3">
          <CurveQueries account={account} ask={ask} />
        </div>
      )}
      <div className="mt-4 border-t pt-3">
        <DatePicker date={date} plot={plot} select={select} />
        <DailyValues date={date} point={exact} />
        {ask && exact && !exact.initial && (
          <div className="mt-3">
            <CurveQueries account={account} ask={ask} date={date} />
          </div>
        )}
      </div>
    </figure>
  );
}

export function ReviewCurveList({
  curves,
  ask,
}: {
  curves: unknown;
  ask: Ask;
}) {
  const result = useMemo(() => reviewCurvesSchema.safeParse(curves), [curves]);
  return result.success
    ? result.data.map((curve) => (
        <AccountCurve
          ask={ask}
          curve={curve}
          key={`${curve.account}-${curve.start}-${curve.end}`}
        />
      ))
    : null;
}
