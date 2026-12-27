"use client";

import type { ThsMonthSummary } from "@milo/contracts";
import {
  ArrowUpRight,
  Bell,
  CalendarDays,
  ChartNoAxesColumn,
  NotebookPen,
  RefreshCw,
} from "lucide-react";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  allocationMode,
  currentMonth,
  type MonthlyQuestion,
  monthlyReports,
  rememberReviewForReconnect,
  savedMonths,
  syncMonth,
  validMonth,
} from "./history-ui";

interface PickerProps {
  hasHoldings: boolean;
  local: boolean;
  month: string | null;
  onEnter: (month: string, report?: MonthlyQuestion) => void;
  onMemory: () => void;
  onPeriodic: () => void;
}

function syncAction(saved: boolean, syncing: boolean) {
  const action = saved
    ? ({ label: "重新同步", variant: "ghost" } as const)
    : ({ label: "同步并开始复盘", variant: "default" } as const);
  return syncing ? { ...action, label: "正在同步…" } : action;
}

function HistoryPicker({
  hasHoldings,
  local,
  month,
  onEnter,
  onMemory,
  onPeriodic,
}: PickerProps) {
  const id = useId();
  const latest = currentMonth();
  const [selected, setSelected] = useState(
    month === allocationMode ? latest : (month ?? latest)
  );
  const [rows, setRows] = useState<ThsMonthSummary[] | null>(null);
  const [error, setError] = useState("");
  const [expired, setExpired] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const summary = rows?.find((row) => row.month === selected);
  const valid = validMonth(selected, latest);
  const action = syncAction(Boolean(summary), syncing);

  const load = useCallback(async (notice = "") => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setRows(null);
    setError("");
    try {
      const months = await savedMonths(controller.signal);
      if (!controller.signal.aborted) {
        setRows(months);
        setError(notice);
      }
    } catch {
      if (!controller.signal.aborted) {
        setError("未能读取本机已同步的月份，请重试。");
      }
    }
  }, []);
  useEffect(() => {
    void load();
    return () => pending.current?.abort();
  }, [load]);
  const retry = useCallback(() => load(), [load]);
  const choose = useCallback(
    (event: ChangeEvent<HTMLInputElement> | MouseEvent<HTMLButtonElement>) => {
      setSelected(event.currentTarget.value);
      if (rows && !expired) {
        setError("");
      }
    },
    [rows, expired]
  );
  const enter = useCallback(() => onEnter(selected), [onEnter, selected]);
  const openReport = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      const report = monthlyReports.find(
        ({ question }) => question === event.currentTarget.value
      );
      if (summary && valid && report && !syncing) {
        onEnter(summary.month, report.question);
      }
    },
    [onEnter, summary, valid, syncing]
  );
  const allocation = useCallback(() => onEnter(allocationMode), [onEnter]);
  const reconnect = useCallback(
    () => rememberReviewForReconnect(summary?.month),
    [summary]
  );
  const sync = useCallback(async () => {
    if (!(rows && valid) || syncing) {
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setSyncing(true);
    setError("");
    try {
      const response = await syncMonth(selected, summary, controller.signal);
      if (response.ok) {
        onEnter(selected);
        return;
      }
      if (response.status === 409) {
        setSyncing(false);
        await load("其他窗口已更新数据，请核对本机记录后再继续。");
        return;
      }
      if (response.status === 401) {
        setExpired(true);
        setError("请在运行 Milo 的电脑上重新连接同花顺。");
        return;
      }
      if (response.status === 403) {
        setError("当前设备无法同步，请在运行 Milo 的电脑上操作。");
        return;
      }
      setError("未能同步完整的月度数据，请稍后重试。");
    } catch {
      if (!controller.signal.aborted) {
        setError("未能确认同步结果，请重新打开本机复盘核对。");
      }
    } finally {
      if (!controller.signal.aborted) {
        setSyncing(false);
      }
    }
  }, [rows, valid, selected, syncing, summary, load, onEnter]);
  return (
    <>
      <div>
        <label className="text-sm font-medium" htmlFor={id}>
          复盘月份
        </label>
        <Input
          aria-describedby={`${id}-history`}
          aria-invalid={!valid}
          className="bg-sheet mt-2 h-12 min-w-0 font-mono"
          disabled={syncing}
          id={id}
          max={latest}
          onChange={choose}
          placeholder="YYYY-MM"
          type="month"
          value={selected}
        />
        <p
          className="text-muted-foreground mt-2 text-[13px] leading-5"
          id={`${id}-history`}
        >
          跨月复盘请逐月同步。
        </p>
      </div>
      {rows && rows.length > 0 && (
        <section aria-label="本机已同步的月份">
          <p className="text-muted-foreground mb-2 text-sm">本机已同步</p>
          <div className="flex max-h-32 flex-wrap gap-1 overflow-y-auto p-1">
            {rows.map((row) => (
              <Button
                aria-pressed={row.month === selected}
                className="aria-pressed:bg-accent h-11 px-3 font-mono text-[13px]"
                disabled={syncing}
                key={row.month}
                onClick={choose}
                type="button"
                value={row.month}
                variant="ghost"
              >
                {row.month}
              </Button>
            ))}
          </div>
        </section>
      )}
      <div
        aria-live="polite"
        className="text-muted-foreground border-border border-t pt-4 text-sm leading-6 tabular-nums"
      >
        {!valid && <p>请选择不晚于 {latest} 的月份（北京时间）。</p>}
        {!(rows || error) && <p>正在读取本机记录…</p>}
        {rows !== null && valid && (
          <p>
            {summary
              ? `截至 ${summary.through} · ${summary.accountCount} 个账户 · ${summary.transactionCount} 条流水`
              : "本机还没有这个月的数据。同步后可直接提问。"}
          </p>
        )}
        {error.length > 0 && <p className="text-destructive">{error}</p>}
      </div>
      {summary !== undefined &&
        valid === true &&
        monthlyReports.map(({ label, detail, question }) => (
          <Button
            className="bg-sheet h-auto min-h-14 w-full flex-wrap justify-start gap-y-1 whitespace-normal shadow-none"
            disabled={syncing}
            key={question}
            onClick={openReport}
            type="button"
            value={question}
            variant="outline"
          >
            {label}
            <span className="text-muted-foreground text-xs font-normal">
              {detail}
            </span>
            <ArrowUpRight aria-hidden className="ml-auto" />
          </Button>
        ))}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {!rows && error.length > 0 && (
          <Button className="h-11" onClick={retry} type="button">
            重新读取
          </Button>
        )}
        {expired === true && local && (
          <Button asChild className="h-11" variant="outline">
            <a href="/api/ledger/connect" onClick={reconnect}>
              重新连接
            </a>
          </Button>
        )}
        {rows && !expired && (
          <Button
            className="h-11"
            disabled={!valid || syncing}
            onClick={sync}
            type="button"
            variant={action.variant}
          >
            {syncing === true && (
              <RefreshCw aria-hidden className="motion-safe:animate-spin" />
            )}
            {action.label}
          </Button>
        )}
        {summary && (
          <Button
            className="h-11"
            disabled={syncing || !valid}
            onClick={enter}
            type="button"
          >
            本机提问
          </Button>
        )}
      </div>
      <div className="border-border grid grid-cols-2 gap-2 border-t pt-3">
        <Button
          className="bg-sheet h-auto min-h-14 flex-wrap gap-x-1.5 gap-y-0.5 whitespace-normal shadow-none"
          disabled={syncing}
          onClick={onMemory}
          type="button"
          variant="outline"
        >
          <NotebookPen aria-hidden className="text-success" />
          个人记忆
          <span className="text-muted-foreground w-full text-xs font-normal">
            期限与投资原则
          </span>
        </Button>
        <Button
          className="bg-sheet h-auto min-h-14 flex-wrap gap-x-1.5 gap-y-0.5 whitespace-normal shadow-none"
          disabled={syncing}
          onClick={onPeriodic}
          type="button"
          variant="outline"
        >
          <Bell aria-hidden className="text-success" />
          定期复盘
          <span className="text-muted-foreground w-full text-xs font-normal">
            周报与月报提醒
          </span>
        </Button>
      </div>
      {hasHoldings === true && (
        <div>
          <Button
            className="bg-sheet min-h-14 w-full justify-start shadow-none"
            disabled={syncing}
            onClick={allocation}
            type="button"
            variant="outline"
          >
            <ChartNoAxesColumn aria-hidden className="text-success" />
            查看持仓分布
            <span className="text-muted-foreground text-xs font-normal">
              无需月报
            </span>
            <ArrowUpRight aria-hidden className="ml-auto" />
          </Button>
          <p className="text-muted-foreground mt-2 text-[13px] leading-5">
            进入持仓分布后，问「持仓财报」查看本机已收录的披露，也可以为持仓公司新建跟踪委托。
          </p>
        </div>
      )}
      <details className="text-muted-foreground text-[13px] leading-5">
        <summary className="focus-visible:outline-ring hover:text-foreground min-h-11 cursor-pointer rounded-sm py-3 focus-visible:outline-2">
          复盘问法和数据要求
        </summary>
        <ul className="list-disc space-y-2 pl-5">
          <li>问「最近两个月的净转入」，再问「按月明细」或「收益归因」。</li>
          <li>
            问「交易时间线」或「最近一次清仓的交易时间线」。核对清仓成本需要从建仓到清仓的完整流水。
          </li>
          <li>
            问「这周的仓位变化图」，Milo 还会核对本机已有的同花顺持仓快照。
          </li>
          <li>
            也可以问「盈亏日历」「收益曲线和最大回撤」或「最近三个月，哪些股票持续拖累收益？」
          </li>
        </ul>
      </details>
    </>
  );
}

export function HistoryDialog({
  hasHoldings,
  local,
  month,
  onEnter,
  onMemory,
  onPeriodic,
  syncPrompt,
  clearPrompt,
  disabled,
}: PickerProps & {
  disabled: boolean;
  syncPrompt: string | null;
  clearPrompt: () => void;
}) {
  const [manual, setManual] = useState(false);
  const open = manual || syncPrompt !== null;
  const setOpen = useCallback(
    (value: boolean) => {
      setManual(value);
      if (!value) {
        clearPrompt();
      }
    },
    [clearPrompt]
  );
  const periodic = useCallback(() => {
    setOpen(false);
    onPeriodic();
  }, [onPeriodic, setOpen]);
  const memory = useCallback(() => {
    setOpen(false);
    onMemory();
  }, [onMemory, setOpen]);
  const modeLabel = month === allocationMode ? "持仓分布" : month;
  const enter = useCallback(
    (value: string, report?: MonthlyQuestion) => {
      setOpen(false);
      onEnter(value, report);
    },
    [onEnter, setOpen]
  );
  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogTrigger asChild>
        <Button
          className={cn(
            "h-11 gap-1.5 px-2 text-[13px] has-[>svg]:px-2",
            month ? "text-success" : "text-muted-foreground font-normal"
          )}
          disabled={disabled}
          type="button"
          variant="ghost"
        >
          <CalendarDays aria-hidden className="hidden sm:block" />
          <span
            className={month === allocationMode ? "max-sm:sr-only" : undefined}
          >
            本机复盘
          </span>
          {modeLabel !== null && (
            <span className="font-mono text-xs">{modeLabel}</span>
          )}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] gap-3 overflow-y-auto rounded-2xl p-5 sm:max-w-md sm:p-7">
        <DialogTitle>同花顺账本复盘</DialogTitle>
        <DialogDescription className="leading-6">
          复盘问题和账本数据留在本机，不会发给 DeepSeek。
        </DialogDescription>
        {open === true && (
          <HistoryPicker
            hasHoldings={hasHoldings}
            local={local}
            month={syncPrompt ?? month}
            onEnter={enter}
            onMemory={memory}
            onPeriodic={periodic}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
