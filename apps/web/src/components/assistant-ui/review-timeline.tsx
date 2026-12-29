"use client";

import type { ReviewTimeline } from "@milo/contracts";
import { ChevronRight } from "lucide-react";
import { type MouseEvent, useCallback, useEffect, useRef } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { HoldForm } from "./hold-form";
import { RedemptionForm } from "./redemption-form";
import {
  type TimelineAction,
  type TimelineItem,
  timelineDetails,
  timelineHoldSale,
  timelineJumps,
  timelinePage,
  timelineRedemption,
  timelineSaleQuestion,
  timelineTitles,
} from "./timeline-ui";

type Ask = TimelineAction["ask"] | undefined;

function Entry({
  item,
  selected,
  ask,
}: {
  item: TimelineItem;
  selected: boolean;
  ask: Ask;
}) {
  const {
    date,
    label,
    operation,
    amount,
    quantity,
    price,
    fee,
    currency,
    account,
  } = item;
  const { phase, side, dateKind, balance, cost, realized } =
    timelineDetails(item);
  const select = useCallback(() => ask?.(item.ref), [ask, item.ref]);
  const active = !selected && ask !== undefined;
  const body = (
    <>
      <span className="text-muted-foreground flex w-full flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-4">
        <time className="text-foreground font-mono" dateTime={date}>
          <span className="sr-only">{dateKind}</span>
          {date}
        </time>
        {side !== undefined && <span>{side}</span>}
        <span>
          {item.book === "fund" ? "基金" : "股票"}账户 {account}
        </span>
        <span>{currency ?? "币种未知"}</span>
        <span className="ml-auto flex min-w-0 items-center gap-1 font-mono">
          {item.ref}
          {active === true && <ChevronRight aria-hidden className="size-3" />}
        </span>
      </span>
      <span className="flex w-full flex-wrap items-baseline gap-x-2 gap-y-1 font-medium">
        {phase !== undefined && (
          <Badge
            className="rounded-sm px-1.5 py-0"
            variant={selected ? "default" : "secondary"}
          >
            {phase}
          </Badge>
        )}
        <bdi>{operation}</bdi>
        <bdi className="min-w-0">{label}</bdi>
        <span className="ml-auto min-w-0 font-mono">
          <span className="text-muted-foreground font-sans text-xs font-normal">
            金额{" "}
          </span>
          <bdi>{amount ?? "未提供"}</bdi>
        </span>
      </span>
      <span className="text-muted-foreground flex w-full flex-wrap gap-x-3 text-xs leading-5">
        <span>
          数量 <bdi className="font-mono">{quantity ?? "未提供"}</bdi>
        </span>
        <span>
          单价 <bdi className="font-mono">{price ?? "未提供"}</bdi>
        </span>
        <span>
          费用 <bdi className="font-mono">{fee ?? "未提供"}</bdi>
        </span>
      </span>
      {balance !== undefined && (
        <span className="flex w-full flex-wrap gap-x-3 text-xs leading-5">
          <span>
            持仓余量 <bdi className="font-mono">{balance}</bdi>
          </span>
          {cost !== undefined && <span>{cost}</span>}
          {realized !== undefined && (
            <span className="font-medium">{realized}</span>
          )}
        </span>
      )}
    </>
  );
  const style = cn(
    "flex h-auto min-h-11 w-full min-w-0 flex-col items-start gap-1 rounded-md px-2 py-2 text-left text-[13px] leading-5 font-normal wrap-anywhere whitespace-normal",
    selected && "bg-success/5"
  );
  return (
    <li
      aria-current={selected ? "step" : undefined}
      className="before:bg-border relative min-w-0 pl-4 before:absolute before:inset-y-0 before:left-2 before:w-px first:before:top-4 last:before:bottom-auto last:before:h-4 only:before:hidden"
    >
      <span
        aria-hidden
        className={cn(
          "ring-sheet absolute top-3 left-2 size-2 -translate-x-1/2 rounded-full border ring-2",
          selected
            ? "border-success bg-success"
            : "border-muted-foreground bg-sheet"
        )}
      />
      {active ? (
        <Button
          className={style}
          onClick={select}
          type="button"
          variant="ghost"
        >
          {body}
          <span className="sr-only">查看当笔详情</span>
        </Button>
      ) : (
        <div className={style}>
          {selected === true && <span className="sr-only">已选中</span>}
          {body}
        </div>
      )}
    </li>
  );
}

function TimelineHeader({
  timeline,
  action,
}: {
  timeline: ReviewTimeline;
  action: TimelineAction | undefined;
}) {
  const ask = action?.ask;
  const { direction, range, more, back } = timelinePage(timeline);
  const jumps = timelineJumps(timeline);
  const sale = timelineSaleQuestion(timeline);
  const redemption = timelineRedemption(timeline);
  const hold = timelineHoldSale(timeline);
  const run = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => ask?.(event.currentTarget.value),
    [ask]
  );
  return (
    <figcaption className="mx-1.5 border-b pb-2">
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-2">
        <div>
          <span className="text-sm font-medium">
            {timelineTitles[timeline.kind]}
          </span>
          <span className="text-muted-foreground ml-2 text-xs">
            {direction}
          </span>
          <p className="text-muted-foreground mt-0.5 text-xs">{range}</p>
        </div>
        {ask !== undefined && timeline.selected !== undefined && (
          <div className="flex flex-wrap gap-1">
            {sale !== undefined && (
              <Button
                className="h-11 px-2 text-[13px]"
                onClick={run}
                type="button"
                value={sale}
                variant="secondary"
              >
                核对卖出盈亏
              </Button>
            )}
            <Button
              className="h-11 px-2 text-[13px]"
              onClick={run}
              type="button"
              value="返回时间线"
              variant={sale ? "ghost" : "secondary"}
            >
              返回时间线
            </Button>
          </div>
        )}
        {ask !== undefined && (back || more) && (
          <div className="flex gap-1">
            <Button
              className="h-11 px-1.5 text-[13px]"
              disabled={!back}
              onClick={run}
              type="button"
              value="上一页"
              variant="ghost"
            >
              上一页
            </Button>
            <Button
              className="h-11 px-1.5 text-[13px]"
              disabled={!more}
              onClick={run}
              type="button"
              value="下一页"
              variant="ghost"
            >
              下一页
            </Button>
          </div>
        )}
      </div>
      {action?.comparison !== undefined && (
        <Button
          className="mt-1 min-h-11 px-2 text-[13px]"
          onClick={run}
          type="button"
          value={action.comparison}
          variant="secondary"
        >
          {action.comparison}
        </Button>
      )}
      {ask !== undefined && jumps.length > 0 && (
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          <span className="text-muted-foreground text-xs">跳转至</span>
          {jumps.map((question) => (
            <Button
              className="min-h-11 px-2 text-[13px]"
              key={question}
              onClick={run}
              type="button"
              value={question}
              variant="secondary"
            >
              {question}
            </Button>
          ))}
        </div>
      )}
      <p className="text-muted-foreground mt-1 text-xs leading-5">
        {timeline.cycleCount
          ? "每次持仓从建仓到清仓，账户序号沿用原月报。"
          : "账户序号沿用原月报，同日顺序仅供展示。"}
        {ask !== undefined && !timeline.selected && "选一笔查看详情。"}
      </p>
      {ask !== undefined && hold !== undefined && (
        <HoldForm ask={ask} key={hold.ref} row={hold} />
      )}
      {ask !== undefined && redemption !== undefined && (
        <RedemptionForm ask={ask} key={redemption.ref} row={redemption} />
      )}
    </figcaption>
  );
}

export function ReviewTimelineCard({
  timeline,
  action,
}: {
  timeline: ReviewTimeline;
  action: TimelineAction | undefined;
}) {
  const ask = action?.ask;
  const figure = useRef<HTMLElement>(null);
  const entries = useRef<HTMLElement>(null);
  const active = ask !== undefined;
  const { selected } = timeline;
  useEffect(() => {
    if (!(active || selected)) {
      return;
    }
    // A detail starts with the original ledger entry and note above the list.
    // For a regular page, bring the navigation controls into view instead.
    const frame = requestAnimationFrame(() => {
      const card = figure.current;
      const list = entries.current;
      const current = list?.querySelector('[aria-current="step"]');
      const start = selected ? card?.closest("[data-timeline-answer]") : card;
      if (active && start && start.getBoundingClientRect().top < 0) {
        start.scrollIntoView({ block: "start", behavior: "instant" });
      }
      if (list && current) {
        const view = list.getBoundingClientRect();
        const row = current.getBoundingClientRect();
        if (row.top < view.top || row.bottom > view.bottom) {
          list.scrollTop += row.top - view.top;
        }
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [active, selected]);
  return (
    <figure
      className="bg-sheet mt-4 min-w-0 scroll-mt-3 rounded-xl border px-2 py-3 wrap-anywhere tabular-nums sm:px-3.5"
      ref={figure}
    >
      <TimelineHeader action={action} timeline={timeline} />
      <section
        aria-label="逐笔交易记录"
        className="focus-visible:outline-ring mt-1 max-h-[clamp(11rem,42dvh,30rem)] overflow-y-auto rounded-md p-1 focus-visible:outline-2 sm:max-h-[clamp(11rem,48dvh,30rem)]"
        ref={entries}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: Read-only historical lists also need keyboard scrolling.
        tabIndex={0}
      >
        <ol start={timeline.offset + 1}>
          {timeline.items.map((item) => (
            <Entry
              ask={ask}
              item={item}
              key={item.ref}
              selected={item.ref === selected}
            />
          ))}
        </ol>
      </section>
    </figure>
  );
}
