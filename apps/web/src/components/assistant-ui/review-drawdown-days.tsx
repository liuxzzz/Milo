"use client";

import type { ReviewDrawdownDays } from "@milo/contracts";
import { type MouseEvent, useCallback, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { calendarStatus, dailyAmount } from "./calendar-ui";
import { type CurveAction, drawdownPage } from "./curve-ui";
import { CurveQueries, Reading } from "./review-curves";

type Day = ReviewDrawdownDays["items"][number];
type Ask = CurveAction["ask"];

function Money({ value }: { value: string | null }) {
  const amount = dailyAmount(value?.startsWith("+") ? value.slice(1) : value);
  return (
    <bdi
      className={cn(
        "min-w-0 font-mono",
        amount.sign === "盈" && "text-destructive",
        amount.sign === "亏" && "text-success",
        amount.sign === "缺" && "text-muted-foreground"
      )}
    >
      {amount.text}
    </bdi>
  );
}

function Contribution({ label, item }: { label: string; item: Day["drag"] }) {
  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0">
        {item ? (
          <>
            <bdi>{item.label}</bdi> <Money value={item.profit} />
            {item.ties > 1 && (
              <span className="text-muted-foreground ml-1 text-xs">
                共 {item.ties} 项并列
              </span>
            )}
          </>
        ) : (
          "无"
        )}
      </dd>
    </div>
  );
}

function DrawdownDay({
  day,
  account,
  ask,
}: {
  day: Day;
  account: number;
  ask: Ask | undefined;
}) {
  const { date, profit, drawdownPct, entries, drag, gain, status } = day;
  return (
    <li className="min-w-0 space-y-2 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <time className="font-mono text-sm font-medium" dateTime={date}>
          {date}
        </time>
        <span
          className={cn(
            "text-xs",
            status === "mismatch" ? "text-destructive" : "text-muted-foreground"
          )}
        >
          {calendarStatus[status]}
        </span>
        <span className="text-muted-foreground ml-auto text-xs">
          原始流水 {entries} 条
        </span>
      </div>
      <dl className="grid min-w-0 grid-cols-2 gap-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <dt className="text-muted-foreground">账户盈亏</dt>
          <dd className="min-w-0 font-medium">
            <Money value={profit} />
          </dd>
        </div>
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <dt className="text-muted-foreground">累计回撤</dt>
          <dd className="min-w-0 font-mono">
            {drawdownPct === null ? (
              <span className="text-muted-foreground font-sans">
                无净值记录
              </span>
            ) : (
              <Reading metric="回撤" value={drawdownPct} />
            )}
          </dd>
        </div>
      </dl>
      {status === "matched" ? (
        <dl className="grid min-w-0 gap-x-2 gap-y-1 @lg:grid-cols-2">
          <Contribution item={drag} label="主要拖累" />
          <Contribution item={gain} label="主要正贡献" />
        </dl>
      ) : (
        <p className="text-muted-foreground text-xs">当日各品种贡献未核实。</p>
      )}
      {ask !== undefined && (
        <div className="ml-auto max-w-72">
          <CurveQueries account={account} ask={ask} date={date} />
        </div>
      )}
    </li>
  );
}

function DrawdownControls({
  report,
  ask,
}: {
  report: ReviewDrawdownDays;
  ask: Ask;
}) {
  const { back, more } = drawdownPage(report);
  const navigate = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      const query = event.currentTarget.value;
      if (query === "上一页" || query === "下一页" || query === "返回曲线") {
        ask(query);
      }
    },
    [ask]
  );
  return (
    <div className="flex flex-wrap items-center justify-end gap-1">
      <Button
        className="mr-auto h-11 px-2 text-[13px]"
        onClick={navigate}
        type="button"
        value="返回曲线"
        variant="secondary"
      >
        返回曲线
      </Button>
      {(back === true || more === true) && (
        <>
          <Button
            className="h-11 px-2 text-[13px]"
            disabled={!back}
            onClick={navigate}
            type="button"
            value="上一页"
            variant="ghost"
          >
            上一页
          </Button>
          <Button
            className="h-11 px-2 text-[13px]"
            disabled={!more}
            onClick={navigate}
            type="button"
            value="下一页"
            variant="ghost"
          >
            下一页
          </Button>
        </>
      )}
    </div>
  );
}

export function ReviewDrawdownDaysCard({
  report,
  ask,
}: {
  report: ReviewDrawdownDays;
  ask: Ask | undefined;
}) {
  const figure = useRef<HTMLElement>(null);
  const { account, peak, trough, start, currency, items, offset } = report;
  const { range } = drawdownPage(report);
  const active = ask !== undefined;
  useEffect(() => {
    if (!active) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      // Only the first page needs the full period summary above the dates.
      const card = figure.current;
      const top = offset ? card : card?.closest("[data-drawdown-answer]");
      if (top && top.getBoundingClientRect().top < 0) {
        top.scrollIntoView({ block: "start", behavior: "instant" });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [active, offset]);
  return (
    <figure
      className="bg-sheet @container mt-4 min-w-0 rounded-xl border px-3 py-3 text-[13px] leading-5 wrap-anywhere tabular-nums sm:px-4"
      ref={figure}
    >
      <figcaption className="space-y-1.5 border-b pb-3">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <span className="text-sm font-medium">回撤期间的逐日归因</span>
          <span className="text-muted-foreground">
            账户 {account} · {currency ?? "币种未知"}
          </span>
        </div>
        <p className="text-muted-foreground flex flex-wrap gap-x-3 text-xs">
          <span>
            峰值{" "}
            <time className="font-mono" dateTime={peak}>
              {peak}
            </time>
          </span>
          <span>
            谷底{" "}
            <time className="font-mono" dateTime={trough}>
              {trough}
            </time>
          </span>
        </p>
        <p className="text-muted-foreground text-xs">
          从 {start} 起只列有记录的日期。{range}。
        </p>
      </figcaption>
      <ol className="divide-y" start={offset + 1}>
        {items.map((day) => (
          <DrawdownDay account={account} ask={ask} day={day} key={day.date} />
        ))}
      </ol>
      <div className="space-y-2 border-t pt-2">
        <p className="text-muted-foreground text-xs leading-5">
          核对账户盈亏、日历盈亏与品种小计。原始流水含非买卖记录，查询交易流水时只列证券交易。
        </p>
        {ask !== undefined && <DrawdownControls ask={ask} report={report} />}
      </div>
    </figure>
  );
}
