"use client";

import { reviewCalendarsSchema } from "@milo/contracts";
import {
  type ChangeEventHandler,
  type MouseEvent,
  useCallback,
  useId,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  type Calendar,
  type CalendarAction,
  type CalendarDay,
  calendarStatus,
  dailyAmount,
  monthCells,
  weekdays,
} from "./calendar-ui";

type Cell = ReturnType<typeof monthCells>[number];
type Ask = CalendarAction["ask"] | undefined;

function DayCell({
  cell,
  group,
  selected,
  onSelect,
}: {
  cell: Cell;
  group: string;
  selected: boolean;
  onSelect: ChangeEventHandler<HTMLInputElement>;
}) {
  const { record, column, number, label, afterCutoff } = cell;
  const style = { gridColumnStart: column };
  if (!record) {
    return (
      <span
        className="text-muted-foreground flex min-h-14 flex-col items-center justify-center gap-1 text-xs leading-4"
        style={style}
      >
        <span className="sr-only">
          {label} {afterCutoff ? "截止日后" : "无记录"}
        </span>
        <span aria-hidden className="font-mono">
          {number}
        </span>
        <span aria-hidden className="h-4">
          {afterCutoff ? "" : "—"}
        </span>
      </span>
    );
  }
  const amount = dailyAmount(record.profit);
  const status = calendarStatus[record.status];
  const title = `${label}，账户盈亏${amount.label}，${status}`;
  return (
    <label className="min-w-0 cursor-pointer p-px" style={style} title={title}>
      <input
        aria-label={title}
        checked={selected}
        className="peer sr-only"
        name={group}
        onChange={onSelect}
        type="radio"
        value={record.date}
      />
      <span
        aria-hidden
        className={cn(
          "peer-checked:ring-foreground peer-focus-visible:outline-ring hover:ring-foreground/50 relative flex min-h-14 flex-col items-center justify-center gap-1 rounded-md text-xs leading-4 peer-checked:ring-2 peer-checked:ring-inset peer-focus-visible:z-10 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-1 hover:ring-1",
          amount.sign === "盈" && "bg-destructive/6 text-destructive",
          amount.sign === "亏" && "bg-success/10 text-success",
          amount.sign === "0" && "bg-secondary",
          amount.sign === "缺" && "text-muted-foreground border border-dashed"
        )}
      >
        <span className="text-foreground font-mono">{number}</span>
        {record.status === "mismatch" && (
          <span className="absolute top-1 right-1 font-bold">!</span>
        )}
        <span
          className={cn(
            "font-medium",
            amount.text.length <= 9 && "@min-[34rem]:hidden"
          )}
        >
          {amount.sign}
        </span>
        {amount.text.length <= 9 && (
          <span className="hidden font-mono @min-[34rem]:inline">
            {amount.text}
          </span>
        )}
      </span>
    </label>
  );
}

function DetailAmount({
  label,
  amount,
}: {
  label: string;
  amount: string | null;
}) {
  const value = dailyAmount(amount);
  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-mono wrap-anywhere">
        <span className="sr-only">{value.label}</span>
        <bdi aria-hidden>{value.text}</bdi>
      </dd>
    </div>
  );
}

function DailyDetails({
  day,
  account,
  ask,
}: {
  day: CalendarDay;
  account: number;
  ask: Ask;
}) {
  const { date, status } = day;
  const followUp = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      const topic = event.currentTarget.value;
      if (topic === "收益归因" || topic === "交易流水") {
        ask?.({ account, date, topic });
      }
    },
    [account, ask, date]
  );
  return (
    <div className="mt-3 border-t pt-3">
      <div aria-atomic="true" aria-live="polite">
        <div className="flex flex-wrap items-baseline justify-between gap-1">
          <time className="font-mono font-medium" dateTime={date}>
            {date}
          </time>
          <span
            className={cn(
              "text-xs",
              status === "mismatch"
                ? "text-destructive"
                : "text-muted-foreground"
            )}
          >
            {calendarStatus[status]}
          </span>
        </div>
        <dl className="mt-2 space-y-1.5 text-[13px] leading-5">
          <DetailAmount amount={day.profit} label="账户盈亏" />
          <DetailAmount amount={day.calendarProfit} label="独立日历盈亏" />
          <div className="flex flex-wrap justify-between gap-2">
            <dt className="text-muted-foreground">原始流水</dt>
            <dd>{day.entries} 条</dd>
          </div>
        </dl>
        <p className="text-muted-foreground mt-2 text-xs leading-5">
          核对账户盈亏、日历盈亏与品种小计。原始流水含非买卖记录，查交易流水仅列证券交易。
        </p>
      </div>
      {ask !== undefined && (
        <div className="mt-3 flex flex-wrap gap-2">
          {(["收益归因", "交易流水"] as const).map((topic) => (
            <Button
              aria-label={`查看账户${account} ${date} 的${topic}`}
              className="h-11 flex-1 px-2 shadow-none"
              key={topic}
              onClick={followUp}
              type="button"
              value={topic}
              variant="outline"
            >
              查{topic}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

function AccountCalendar({ calendar, ask }: { calendar: Calendar; ask: Ask }) {
  const group = useId();
  const { month, through, account, kind, currency, days } = calendar;
  const [date, setDate] = useState(calendar.selectedDate);
  const selected = days.find((day) => day.date === date) ?? days.at(-1);
  const select = useCallback<ChangeEventHandler<HTMLInputElement>>(
    (event) => setDate(event.currentTarget.value),
    []
  );
  const title = `${month} 盈亏日历`;
  const accountLabel = `账户 ${account} · ${kind === "stock" ? "股票" : "基金"} · ${currency ?? "币种未知"}`;
  return (
    <figure className="bg-sheet @container mt-4 min-w-0 rounded-xl border px-1 py-4 text-sm wrap-anywhere tabular-nums sm:p-5">
      <figcaption className="mx-2.5 sm:mx-0">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <span className="font-medium">{title}</span>
          <span className="text-muted-foreground text-[13px]">
            {accountLabel}
          </span>
        </div>
        <p className="text-muted-foreground mt-1 text-xs leading-5">
          截至{" "}
          <time className="font-mono" dateTime={through}>
            {through}
          </time>
          {days.length > 0 && " · 选择日期查看金额与流水条数"}
        </p>
      </figcaption>
      <fieldset className="mt-3 min-w-0">
        <legend className="sr-only">
          {title}，{accountLabel}，选择日期
        </legend>
        <div
          aria-hidden
          className="text-muted-foreground mb-1 grid grid-cols-7 text-center text-xs leading-6"
        >
          {weekdays.map((day) => (
            <span key={day}>{day}</span>
          ))}
        </div>
        <div className="grid grid-cols-7">
          {monthCells(calendar).map((cell) => (
            <DayCell
              cell={cell}
              group={group}
              key={cell.date}
              onSelect={select}
              selected={selected?.date === cell.date}
            />
          ))}
        </div>
      </fieldset>
      <div className="mx-2.5 sm:mx-0">
        <p className="text-muted-foreground mt-2 flex flex-wrap gap-x-3 text-xs leading-5">
          <span className="text-destructive">盈 · 盈利</span>
          <span className="text-success">亏 · 亏损</span>
          <span>0 持平</span>
          <span>缺 未提供</span>
          <span>— 无记录</span>
          <span>空白 截止日后</span>
          {days.some((day) => day.status === "mismatch") && (
            <span>! 金额不一致</span>
          )}
        </p>
        {selected ? (
          <DailyDetails account={account} ask={ask} day={selected} />
        ) : (
          <p className="mt-3 border-t pt-3">截至该日，这个账户暂无逐日记录。</p>
        )}
      </div>
    </figure>
  );
}

export function ReviewCalendarList({
  calendars,
  ask,
}: {
  calendars: unknown;
  ask: Ask;
}) {
  const result = reviewCalendarsSchema.safeParse(calendars);
  if (!result.success) {
    return null;
  }
  return result.data.map((calendar) => (
    <AccountCalendar
      ask={ask}
      calendar={calendar}
      key={`${calendar.month}-${calendar.account}`}
    />
  ));
}
