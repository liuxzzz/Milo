"use client";

import {
  type HistoryJob,
  type HistoryPlan,
  type HistoryProgress,
  type HistorySelection,
  historyGaps,
  historySyncLimit,
} from "@milo/contracts";
import { planHistorySync } from "@milo/domain";
import { ArrowLeft, Check, RefreshCw } from "lucide-react";
import {
  type ChangeEvent,
  type MouseEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  failureText,
  inProgress,
  precedingMonths,
  RangeErrorMessage,
  type RangeRequest,
  rangeAction,
} from "./history-range-api";
import { currentMonth, validMonth } from "./history-ui";
import { sourceTime } from "./holding-watch-ui";

function useRange(month: string) {
  const [selection, setSelection] = useState(() => {
    const last = validMonth(month) ? month : currentMonth();
    return { first: precedingMonths(last, 3), last };
  });
  const [data, setData] = useState<HistoryProgress | null>(null);
  const [busy, setBusy] = useState(true);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  const run = useCallback(async (action: RangeRequest, poll = false) => {
    if (active.current) {
      return;
    }
    const ctl = new AbortController();
    active.current = ctl;
    if (!poll) {
      setBusy(true);
    }
    setError("");
    try {
      const value = await rangeAction(
        action,
        AbortSignal.any([ctl.signal, AbortSignal.timeout(15_000)])
      );
      if (!ctl.signal.aborted) {
        setData(value);
        setConfirm(false);
      }
    } catch (cause) {
      if (!ctl.signal.aborted) {
        setError(
          cause instanceof RangeErrorMessage
            ? cause.message
            : "无法核实月报进度，请重新读取。"
        );
        setConfirm(false);
      }
    } finally {
      if (active.current === ctl) {
        active.current = null;
        setBusy(false);
      }
    }
  }, []);
  const refresh = useCallback(() => run({ kind: "load" }), [run]);
  useEffect(() => {
    void refresh();
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [refresh]);
  const job = data?.job ?? null;
  const running = inProgress(job);
  useEffect(() => {
    if (!inProgress(job) || busy || confirm || error) {
      return;
    }
    const timer = window.setTimeout(() => run({ kind: "load" }, true), 4000);
    return () => window.clearTimeout(timer);
  }, [job, busy, confirm, error, run]);
  const edit = useCallback((next: HistorySelection) => {
    setSelection(next);
    setData((value) => (value ? { ...value, plan: null } : value));
  }, []);
  const change = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const { name, value } = event.currentTarget;
      edit({ ...selection, [name]: value });
    },
    [selection, edit]
  );
  const preset = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      const count = Number(event.currentTarget.value);
      if (count === 0 && job) {
        edit({ first: job.plan.first, last: job.plan.last });
        return;
      }
      const latest = data?.today.slice(0, 7) ?? currentMonth();
      const last = validMonth(selection.last, latest) ? selection.last : latest;
      edit({ first: precedingMonths(last, count), last });
    },
    [job, edit, data, selection.last]
  );
  const preview = useCallback(
    () => run({ kind: "load", selection }),
    [selection, run]
  );
  const start = useCallback(() => {
    if (data?.plan && !running) {
      void run({ kind: "start", expectedId: job?.id ?? null, plan: data.plan });
    }
  }, [running, job, data, run]);
  const toggle = useCallback(() => {
    // A background status read must not dismiss a pending stop confirmation.
    active.current?.abort();
    active.current = null;
    setConfirm((value) => !value);
  }, []);
  const stop = useCallback(() => {
    if (confirm && job && running) {
      void run({ kind: "stop", job });
    }
  }, [job, confirm, running, run]);
  return {
    data,
    busy,
    confirm,
    error,
    selection,
    job,
    running,
    refresh,
    preview,
    change,
    preset,
    start,
    toggle,
    stop,
  };
}
type Range = ReturnType<typeof useRange>;
const labels = {
  waiting: "等待同步",
  running: "正在同步",
  failed: "同步中断",
  stopped: "已停止",
  completed: "已补齐",
};
function JobStatus({ job, range }: { job: HistoryJob; range: Range }) {
  const tasks = historyGaps(job.plan);
  const current = tasks[job.completed]?.month;
  const { running, confirm, stop, toggle } = range;
  const ready =
    job.status === "waiting" &&
    job.nextAt &&
    Date.parse(job.nextAt) > Date.now();
  const stalled = job.nextAt && Date.parse(job.nextAt) + 60_000 < Date.now();
  return (
    <section aria-label="同步进度" className="space-y-2 rounded-lg border p-3">
      <div role="status">
        <p className="flex flex-wrap items-center justify-between gap-1 font-medium">
          <span>
            {labels[job.status]} {running ? current : ""}
          </span>
          <span>
            完成 {job.completed} / {tasks.length}
          </span>
        </p>
        <p className="text-muted-foreground mt-1">
          范围 {job.plan.first} 至 {job.plan.last}
        </p>
        {job.failure !== null && (
          <p className="text-destructive mt-2">{failureText(job)}</p>
        )}
      </div>
      {ready === true && job.nextAt !== null && (
        <p>最早于 {sourceTime(job.nextAt)} 继续。</p>
      )}
      {stalled === true && (
        <p>进度尚未更新，请检查主机上的 Web 和 Agent 服务。</p>
      )}
      {running === true && (
        <>
          <p className="text-muted-foreground">
            关闭页面后主机会继续同步。已完成的月份会保留。
          </p>
          {confirm === true && (
            <p>
              停止后，尚未保存的月份将不再写入。已发出的读取请求可能仍会完成。
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {confirm === true && (
              <Button className="min-h-11" onClick={stop} type="button">
                确认停止
              </Button>
            )}
            <Button
              className="min-h-11"
              onClick={toggle}
              type="button"
              variant="outline"
            >
              {confirm ? "继续同步" : "停止同步"}
            </Button>
          </div>
        </>
      )}
      {(job.status === "failed" || job.status === "stopped") && (
        <p>已保存的月份会保留。选「上次范围」再核对，只补剩余月份。</p>
      )}
    </section>
  );
}
function monthStatus(item: HistoryPlan["entries"][number]) {
  if (!item.stored) {
    return "未同步";
  }
  return item.stored.through === item.through
    ? "已覆盖"
    : `仅到 ${item.stored.through}`;
}
function Preview({
  plan,
  start,
  connect,
}: {
  plan: HistoryPlan;
  start: () => void;
  connect: boolean;
}) {
  const missing = plan.entries.filter((row) => !row.stored).length;
  const count = historyGaps(plan).length;
  const covered = plan.entries.length - count;
  const cutoff = plan.entries.at(-1)?.through;
  return (
    <div className="space-y-3 border-t pt-3">
      <p className="font-medium" role="status">
        已覆盖 {covered} 个月 · 缺少 {missing} 个月 · 待更新 {count - missing}{" "}
        个月
      </p>
      <ul className="divide-y text-xs">
        {plan.entries.map((item) => {
          const ready = item.stored?.through === item.through;
          return (
            <li
              className="flex min-h-8 flex-wrap items-center justify-between gap-x-3 py-1.5"
              key={item.month}
            >
              <span className="font-mono">{item.month}</span>
              <span
                className={cn(
                  "flex items-center gap-1",
                  ready ? "text-muted-foreground" : "text-success font-medium"
                )}
              >
                {ready === true && <Check aria-hidden className="size-3.5" />}
                {monthStatus(item)}
              </span>
            </li>
          );
        })}
      </ul>
      {count === 0 ? (
        <p>
          月报已覆盖至 {cutoff}。如需更新当天的新流水，请返回后单独重新同步。
        </p>
      ) : (
        <>
          <p>
            截止 {cutoff}
            。只读取缺少或未覆盖到期末的同花顺月报，每月完成后至少间隔 40
            秒。不会替换持仓。
          </p>
          {connect ? (
            <p>请先返回月份选择，在主机上连接同花顺。</p>
          ) : (
            <Button className="min-h-11 w-full" onClick={start} type="button">
              确认补齐 {count} 个月
            </Button>
          )}
        </>
      )}
    </div>
  );
}
function RangeEditor({ range, connect }: { range: Range; connect: boolean }) {
  const id = useId();
  const { selection, data, job, preset, change, preview, start } = range;
  const today = data?.today;
  const valid =
    today &&
    !!planHistorySync(selection, [], new Date(`${today}T12:00:00+08:00`));
  return (
    <section aria-label="选择补齐范围" className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-2">
        {(["first", "last"] as const).map((key) => (
          <div className="min-w-0" key={key}>
            <label className="font-medium" htmlFor={id + key}>
              {key === "first" ? "开始月份" : "结束月份"}
            </label>
            <Input
              className="bg-sheet mt-1 h-11 min-w-0 font-mono"
              id={id + key}
              max={today?.slice(0, 7)}
              name={key}
              onChange={change}
              type="month"
              value={selection[key]}
            />
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-1">
        <Button
          className="min-h-11 px-2 text-[13px]"
          onClick={preset}
          type="button"
          value="3"
          variant="ghost"
        >
          往前 3 个月
        </Button>
        <Button
          className="min-h-11 px-2 text-[13px]"
          onClick={preset}
          type="button"
          value="13"
          variant="ghost"
        >
          往前 13 个月
        </Button>
        {job !== null && (
          <Button
            className="min-h-11 px-2 text-[13px]"
            onClick={preset}
            type="button"
            value="0"
            variant="ghost"
          >
            上次范围
          </Button>
        )}
      </div>
      <p className="text-muted-foreground">
        含首尾月份，最多 {historySyncLimit}{" "}
        个月。本月按北京时间核对到今天。核对范围只读取本机记录。
      </p>
      {!valid && (
        <p className="text-destructive" role="alert">
          请核对月份先后和跨度，最晚可选本月。
        </p>
      )}
      {data?.plan ? (
        <Preview connect={connect} plan={data.plan} start={start} />
      ) : (
        <Button
          className="min-h-11 w-full"
          disabled={!valid}
          onClick={preview}
          type="button"
          variant="outline"
        >
          核对范围
        </Button>
      )}
    </section>
  );
}
export function HistoryRange({
  month,
  needsConnection,
  onBack,
}: {
  month: string;
  needsConnection: boolean;
  onBack: (expired: boolean) => void;
}) {
  const range = useRange(month);
  const { job, running, busy, error, data, refresh, confirm } = range;
  const expired = job?.failure === "authorization";
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const back = useCallback(() => onBack(expired), [onBack, expired]);
  return (
    <section
      aria-label="按区间补齐月报"
      className="min-w-0 space-y-3 text-[13px] leading-5 tabular-nums"
    >
      <div className="flex items-center justify-between">
        <Button
          className="min-h-11 px-2"
          disabled={busy}
          onClick={back}
          type="button"
          variant="ghost"
        >
          <ArrowLeft aria-hidden />
          返回月份选择
        </Button>
        <Button
          className="min-h-11 px-2"
          disabled={busy || confirm}
          onClick={refresh}
          type="button"
          variant="ghost"
        >
          <RefreshCw aria-hidden />
          {error ? "重新读取" : "刷新"}
        </Button>
      </div>
      <h3
        className="scroll-mt-20 text-base font-medium outline-none"
        ref={heading}
        tabIndex={-1}
      >
        按区间补齐月报
      </h3>
      {busy === true && <p role="status">正在核对本机进度…</p>}
      {error !== "" && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
      <fieldset className="min-w-0 space-y-4" disabled={busy || error !== ""}>
        {job !== null && <JobStatus job={job} range={range} />}
        {data !== null && !running && (
          <RangeEditor connect={needsConnection} range={range} />
        )}
      </fieldset>
    </section>
  );
}
