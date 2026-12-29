"use client";

import type { HabitEntry, HabitItem, ReviewHabits } from "@milo/contracts";
import { ChevronRight } from "lucide-react";
import {
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
} from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { type HabitsAction, habitPage, habitViews } from "./habits-ui";

type Ask = HabitsAction["ask"] | undefined;
type Run = ((event: MouseEvent<HTMLButtonElement>) => void) | undefined;

function Heading({ report, run }: { report: ReviewHabits; run: Run }) {
  const { account, start, end, view, evidence } = report;
  const current = habitViews[view];
  const title = run ? "操作习惯" : current;
  const { back, more, range } = habitPage(report);
  return (
    <figcaption className="space-y-2 pb-2">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <span className="text-sm font-medium">
          {title} · {account ? `账户 ${account}` : "全部账户"}
        </span>
        <span className="text-muted-foreground font-mono text-xs">
          <time dateTime={start}>{start}</time>
          {end !== start && (
            <>
              {" "}
              至 <time dateTime={end}>{end}</time>
            </>
          )}
        </span>
      </div>
      {run !== undefined && (
        <div className="grid grid-cols-3 gap-1 @lg:grid-cols-6">
          {Object.values(habitViews).map((label) =>
            label === current ? (
              <span
                aria-current="true"
                className="bg-primary text-primary-foreground flex min-h-11 items-center justify-center rounded-md font-medium"
                key={label}
              >
                {label}
              </span>
            ) : (
              <Button
                className="h-auto min-h-11 min-w-0 px-1 text-[13px] whitespace-normal"
                key={label}
                onClick={run}
                type="button"
                value={label}
                variant="secondary"
              >
                {label}
              </Button>
            )
          )}
        </div>
      )}
      {view === "timing" && !evidence && report.count > 0 && (
        <p className="text-muted-foreground text-xs leading-5">
          先列涨后买入和跌后卖出，再列未命中和无法核对的记录，各按时间倒序。
          {run ? "选一组查看两日收盘价或缺少的依据。" : ""}
        </p>
      )}
      {view === "style" && !evidence && report.count > 0 && (
        <p className="text-muted-foreground text-xs leading-5">
          仅列有交易的月份，按时间倒序。深色表示买入或申购，浅色表示卖出或赎回。
          {run ? "选一个月核对原始流水。" : ""}
        </p>
      )}
      {view === "deviations" && (
        <p className="text-muted-foreground text-xs leading-5">
          按生成这份报告时保存的原则回看交易，无法确定交易当时的原则。
        </p>
      )}
      {range !== null && (
        <div className="text-muted-foreground flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs">
          <span>{range}</span>
          {run !== undefined && (
            <div className="flex flex-wrap gap-1 empty:hidden">
              {evidence !== undefined && (
                <Button
                  className="min-h-11 px-2 text-[13px]"
                  onClick={run}
                  type="button"
                  value="返回操作习惯"
                  variant="secondary"
                >
                  返回操作习惯
                </Button>
              )}
              {back === true && (
                <Button
                  className="min-h-11 px-2 text-[13px]"
                  onClick={run}
                  type="button"
                  value="上一页"
                  variant="ghost"
                >
                  上一页
                </Button>
              )}
              {more === true && (
                <Button
                  className="min-h-11 px-2 text-[13px]"
                  onClick={run}
                  type="button"
                  value="下一页"
                  variant="ghost"
                >
                  下一页
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </figcaption>
  );
}

function Row({
  run,
  value,
  selected,
  children,
}: {
  run: Run;
  value: string;
  selected: boolean;
  children: ReactNode;
}) {
  const style = cn(
    "flex h-auto min-h-11 w-full min-w-0 items-center justify-start gap-2 rounded-md px-2 py-2 text-left text-[13px] leading-5 font-normal whitespace-normal has-[>svg]:px-2",
    selected && "bg-secondary"
  );
  const body = (
    <>
      <span className="text-muted-foreground min-w-6 font-mono text-xs">
        {value}
      </span>
      <span className="min-w-0 flex-1 space-y-0.5">{children}</span>
    </>
  );
  return (
    <li aria-current={selected || undefined} className="py-0.5">
      {run && !selected ? (
        <Button
          className={style}
          onClick={run}
          type="button"
          value={value}
          variant="ghost"
        >
          {body}
          <span className="sr-only">
            {value.startsWith("G") ? "查看这组流水" : "查看这笔交易的详情"}
          </span>
          <ChevronRight
            aria-hidden
            className="text-muted-foreground size-3.5"
          />
        </Button>
      ) : (
        <div className={style}>
          {body}
          {selected === true && (
            <span className="text-success text-xs">已选</span>
          )}
        </div>
      )}
    </li>
  );
}

function Group({
  item,
  view,
}: {
  item: HabitItem;
  view: ReviewHabits["view"];
}) {
  const { title, buys, sells, days, breaches } = item;
  const showRules =
    view !== "deviations" || item.kind === "both" || breaches.length > 3;
  return (
    <>
      <bdi className="block font-medium">{title}</bdi>
      {view === "style" && (
        <span
          aria-hidden
          className="bg-primary/20 my-1 block h-1 w-full overflow-hidden rounded-full"
        >
          <span
            className="bg-primary block h-full"
            style={{ width: `${(buys / (buys + sells)) * 100}%` }}
          />
        </span>
      )}
      <span className="text-muted-foreground flex flex-wrap gap-x-3 text-xs">
        {days > 1 && <span>{days} 个交易日</span>}
        <span>买 {buys} 笔</span>
        <span>卖 {sells} 笔</span>
        {showRules && breaches.length > 0 && (
          <span className="text-foreground">
            与报告生成时的 {breaches.map((number) => `M${number}`).join("、")}{" "}
            有偏差
          </span>
        )}
      </span>
    </>
  );
}

function Entry({ row }: { row: HabitEntry }) {
  const { date, account, sourceAccount, entry, operation, name } = row;
  return (
    <>
      <span className="text-muted-foreground flex flex-wrap gap-x-3 text-xs">
        <time className="font-mono" dateTime={date}>
          {date}
        </time>
        <span>账户 {account}</span>
        <span>
          原月报 #{sourceAccount}-{entry}
        </span>
      </span>
      <span className="flex flex-wrap gap-x-2 font-medium">
        <bdi>{operation}</bdi>
        <bdi>{name}</bdi>
      </span>
    </>
  );
}

function ReportRows({ report, run }: { report: ReviewHabits; run: Run }) {
  const { groups, evidence } = report;
  if (!groups.length) {
    return (
      <p className="text-muted-foreground border-t pt-3">
        此范围内没有可列出的分组。
      </p>
    );
  }
  const list = (
    <ol
      aria-label="交易分组"
      className="divide-y border-t"
      start={report.offset + 1}
    >
      {groups.map((item) => (
        <Row
          key={item.number}
          run={run}
          selected={item.number === evidence?.group}
          value={`G${item.number}`}
        >
          <Group item={item} view={report.view} />
        </Row>
      ))}
    </ol>
  );
  if (!evidence) {
    return list;
  }
  const selected = groups.find(({ number }) => number === evidence.group);
  return (
    <>
      {selected !== undefined && (
        <p className="border-t py-2 font-medium">
          <span className="text-muted-foreground mr-2 font-mono">
            G{selected.number}
          </span>
          <bdi>{selected.title}</bdi>
        </p>
      )}
      <ol
        aria-label="本组交易流水"
        className="divide-y border-y"
        start={evidence.offset + 1}
      >
        {evidence.rows.map((row) => (
          <Row
            key={row.number}
            run={run}
            selected={row.number === evidence.selected}
            value={`E${row.number}`}
          >
            <Entry row={row} />
          </Row>
        ))}
      </ol>
      <p className="text-muted-foreground pt-2 text-xs">
        同日流水的展示顺序不能确定成交先后。
      </p>
      {groups.length > 1 && (
        <details className="mt-1">
          <summary className="focus-visible:outline-ring min-h-11 cursor-pointer rounded-sm py-3 focus-visible:outline-2">
            {run ? "切换本页分组" : "查看本页分组"}
          </summary>
          {list}
        </details>
      )}
    </>
  );
}

export function ReviewHabitsCard({
  report,
  ask,
}: {
  report: ReviewHabits;
  ask: Ask;
}) {
  const figure = useRef<HTMLElement>(null);
  const active = ask !== undefined;
  const run = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => ask?.(event.currentTarget.value),
    [ask]
  );
  const handler = active ? run : undefined;
  // The first answer and a selected trade begin with source notes above the card.
  const showAnswer =
    (report.view === "timing" && report.evidence !== undefined) ||
    (!report.evidence && report.offset === 0) ||
    report.evidence?.selected !== undefined;
  useEffect(() => {
    if (!active) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      const card = figure.current;
      const start = showAnswer ? card?.closest("[data-habits-answer]") : card;
      if (start && start.getBoundingClientRect().top < 0) {
        start.scrollIntoView({ block: "start", behavior: "instant" });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [active, showAnswer]);
  return (
    <figure
      className="bg-sheet @container mt-4 min-w-0 scroll-mt-3 rounded-xl border p-3 text-[13px] leading-5 wrap-anywhere tabular-nums sm:p-4"
      ref={figure}
    >
      <Heading report={report} run={handler} />
      <ReportRows report={report} run={handler} />
    </figure>
  );
}
