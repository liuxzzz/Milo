"use client";

import type { ReviewClosures } from "@milo/contracts";
import { ChevronRight } from "lucide-react";
import { useCallback, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { closureAmounts, type TimelineAction } from "./timeline-ui";

type Ask = TimelineAction["ask"] | undefined;

function Closure({
  row,
  ask,
}: {
  row: ReviewClosures["items"][number];
  ask: Ask;
}) {
  const { ref, openDate, closeDate, source, cycleNumber, days, buys, sells } =
    row;
  const amount = closureAmounts(row);
  const choose = useCallback(() => ask?.(ref), [ask, ref]);
  const content = (
    <>
      <span className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="bg-secondary rounded-sm px-1.5 font-mono text-xs font-medium">
          {ref}
        </span>
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs">
          <time className="font-mono" dateTime={openDate}>
            {openDate}
          </time>
          至
          <time className="font-mono" dateTime={closeDate}>
            {closeDate}
          </time>
        </span>
        {ask !== undefined && (
          <>
            <ChevronRight
              aria-hidden
              className="text-muted-foreground ml-auto size-3.5"
            />
            <span className="sr-only">查看本次清仓时间线</span>
          </>
        )}
      </span>
      <span className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-1 @lg:grid-cols-[1.1fr_1fr_0.85fr_1.2fr]">
        <span
          className={cn(
            "min-w-0 font-medium",
            amount.sign === "盈" && "text-destructive",
            amount.sign === "亏" && "text-success"
          )}
        >
          {amount.label} <bdi className="font-mono">{amount.profit}</bdi>
        </span>
        <span className="min-w-0">
          费用 <bdi className="font-mono">{amount.fee}</bdi>
        </span>
        <span>持有 {days} 天</span>
        <span>
          买 {buys} 笔 · 卖 {sells} 笔
        </span>
      </span>
      <span className="text-muted-foreground text-xs">
        原月报{" "}
        <span className="font-mono">
          {row.sourceMonth} · {source}
        </span>{" "}
        内第 {cycleNumber} 次清仓
      </span>
    </>
  );
  const style =
    "flex h-auto w-full min-w-0 flex-col items-stretch gap-1.5 rounded-md px-2 py-3 text-left text-[13px] leading-5 font-normal wrap-anywhere whitespace-normal";
  return (
    <li className="min-w-0">
      {ask ? (
        <Button
          className={style}
          onClick={choose}
          type="button"
          variant="ghost"
        >
          {content}
        </Button>
      ) : (
        <div className={style}>{content}</div>
      )}
    </li>
  );
}

export function ReviewClosuresCard({
  report,
  ask,
}: {
  report: ReviewClosures;
  ask: Ask;
}) {
  const { items, currency, limit } = report;
  const figure = useRef<HTMLElement>(null);
  const active = ask !== undefined;
  useEffect(() => {
    if (!active) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      const card = figure.current?.closest("[data-closures-answer]");
      if (card && card.getBoundingClientRect().top < 0) {
        card.scrollIntoView({ block: "start", behavior: "instant" });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [active]);
  return (
    <figure
      className="bg-sheet @container mt-4 min-w-0 scroll-mt-3 rounded-xl border px-2 py-3 wrap-anywhere tabular-nums sm:px-3.5"
      ref={figure}
    >
      <figcaption className="mx-2 border-b pb-2">
        <span className="text-sm font-medium">同一证券清仓比较</span>
        <span className="text-muted-foreground ml-2 text-xs">
          从近到远 · {currency ?? "币种未核实"}
        </span>
        <p className="text-muted-foreground mt-1 text-xs leading-5">
          {items.length < limit
            ? `最近 ${limit} 次中可列出 ${items.length} 次。`
            : `最近 ${items.length} 次清仓。`}
          {active === true && "选一次查看原始交易时间线。"}
        </p>
      </figcaption>
      <ol className="divide-y">
        {items.map((row) => (
          <Closure ask={ask} key={row.ref} row={row} />
        ))}
      </ol>
    </figure>
  );
}
