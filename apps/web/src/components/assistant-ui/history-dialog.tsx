"use client";

import type { ThsMonthSummary } from "@milo/contracts";
import { CalendarDays, RefreshCw } from "lucide-react";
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
import { localCopyTime } from "@/lib/ledger-sync";
import { cn } from "@/lib/utils";
import { HistoryRange } from "./history-range";
import {
  allocationMode,
  currentMonth,
  type MonthlyQuestion,
  monthlyReports,
  rememberFirstMonth,
  rememberReviewForReconnect,
  savedMonths,
  syncMonth,
  takeFirstMonth,
  validMonth,
} from "./history-ui";
import { TradePrices } from "./trade-prices";

interface PickerProps {
  local: boolean;
  month: string | null;
  needsConnection: boolean;
  onEnter: (month: string, report?: MonthlyQuestion) => void;
}

function syncAction(saved: boolean, syncing: boolean) {
  const action = saved
    ? ({ label: "重新同步", variant: "ghost" } as const)
    : ({ label: "同步并开始复盘", variant: "default" } as const);
  return syncing ? { ...action, label: "正在同步…" } : action;
}

function HistoryPicker({
  local,
  month,
  onEnter,
  workspace = false,
  needsConnection,
}: PickerProps & { workspace?: boolean }) {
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
  const connect = needsConnection || expired;
  const [range, setRange] = useState(false);
  const openRange = useCallback(() => setRange(true), []);

  const load = useCallback(async (notice = "") => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setSyncing(false);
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
        setError("未能读取本机月报，请先重新读取并核对记录。");
      }
    }
  }, []);
  useEffect(() => {
    void load();
    return () => pending.current?.abort();
  }, [load]);
  const retry = useCallback(() => load(), [load]);
  const closeRange = useCallback(
    (unauthorized: boolean) => {
      if (unauthorized) {
        setExpired(true);
      }
      setRange(false);
      void load();
    },
    [load]
  );
  const choose = useCallback(
    (event: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
      setSelected(event.currentTarget.value);
      if (rows) {
        setError("");
      }
    },
    [rows]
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
  const reconnect = useCallback(
    (event: MouseEvent<HTMLAnchorElement>) => {
      if (workspace || summary) {
        rememberReviewForReconnect(summary?.month);
      } else if (!rememberFirstMonth(selected)) {
        event.preventDefault();
        setError("无法保留复盘月份。请允许此网站使用浏览器存储后再连接。");
      }
    },
    [workspace, summary, selected]
  );
  const sync = useCallback(async () => {
    if (!(rows && valid) || syncing) {
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setSyncing(true);
    setError("");
    const result = await syncMonth(selected, summary, controller.signal);
    if (controller.signal.aborted) {
      return;
    }
    setSyncing(false);
    if (result.kind === "synced") {
      onEnter(selected);
      return;
    }
    if (result.kind === "recheck") {
      await load(`${result.message}已重新读取本机月报，请核对后再操作。`);
      return;
    }
    if (result.kind === "unauthorized") {
      setExpired(true);
      setError(
        local
          ? "同花顺授权已失效，请重新连接。"
          : "请在运行 Milo 的电脑上重新连接同花顺，再打开复盘。"
      );
      return;
    }
    setError(
      summary
        ? `${result.message}可点「本机提问」查看已保存的月报。`
        : result.message
    );
  }, [rows, valid, selected, syncing, summary, load, onEnter, local]);
  if (range) {
    return (
      <HistoryRange
        month={selected}
        needsConnection={connect}
        onBack={closeRange}
      />
    );
  }
  return (
    <>
      <div>
        <div className="flex flex-wrap items-center justify-between">
          <label className="text-sm font-medium" htmlFor={id}>
            复盘月份
          </label>
          <Button
            className="text-success min-h-11 px-2 text-[13px]"
            disabled={syncing}
            onClick={openRange}
            type="button"
            variant="ghost"
          >
            按区间补齐月报
          </Button>
        </div>
        <div className="flex items-center gap-2">
          <Input
            aria-invalid={!valid}
            className="bg-sheet h-12 min-w-0 flex-1 font-mono"
            disabled={syncing}
            id={id}
            max={latest}
            onChange={choose}
            placeholder="YYYY-MM"
            type="month"
            value={selected}
          />
          {rows && rows.length > 0 && (
            <select
              aria-label="本机已同步的月份"
              className="border-input bg-sheet focus-visible:outline-ring h-12 rounded-lg border px-2 text-sm focus-visible:outline-2"
              disabled={syncing}
              onChange={choose}
              value=""
            >
              <option disabled value="">
                已存 {rows.length} 期
              </option>
              {rows.map(({ month: saved }) => (
                <option key={saved} value={saved}>
                  {saved}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>
      <div
        aria-live="polite"
        className="text-muted-foreground text-[13px] leading-5 tabular-nums"
      >
        {!valid && <p>请选择不晚于 {latest} 的月份（北京时间）。</p>}
        {!(rows || error) && <p>正在读取本机记录…</p>}
        {rows !== null && valid && (
          <MonthStatus
            local={local}
            needsConnection={connect}
            summary={summary}
          />
        )}
        {error.length > 0 && <p className="text-destructive">{error}</p>}
      </div>
      {workspace && summary !== undefined && valid === true && (
        <div className="grid grid-cols-3 gap-2">
          {monthlyReports.map(({ label, question }) => (
            <Button
              className="bg-sheet h-11 min-w-0 px-1 text-[13px] shadow-none"
              disabled={syncing}
              key={question}
              onClick={openReport}
              type="button"
              value={question}
              variant="outline"
            >
              {label}
            </Button>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {!rows && error.length > 0 && (
          <Button className="h-11" onClick={retry} type="button">
            重新读取
          </Button>
        )}
        {connect && local && valid && rows !== null && (
          <Button asChild className="h-11" variant="outline">
            <a href="/api/ledger/connect" onClick={reconnect}>
              {expired ? "重新连接" : "连接同花顺"}
            </a>
          </Button>
        )}
        {rows && !connect && (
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
      {workspace && summary !== undefined && valid === true && (
        <TradePrices key={summary.month} month={summary.month} />
      )}
    </>
  );
}

function MonthStatus({
  local,
  needsConnection,
  summary,
}: {
  local: boolean;
  needsConnection: boolean;
  summary: ThsMonthSummary | undefined;
}) {
  if (summary) {
    return (
      <>
        <p>{`截至 ${summary.through} · ${summary.accountCount} 个账户 · ${summary.transactionCount} 条流水`}</p>
        <p>本机保存于 {localCopyTime(summary.importedAt)}</p>
        {needsConnection && !local && (
          <p>如需重新同步，请在运行 Milo 的电脑上连接同花顺。</p>
        )}
      </>
    );
  }
  if (needsConnection) {
    return (
      <p>
        {local
          ? "请先连接同花顺。返回后再确认同步所选月份。"
          : "请在运行 Milo 的电脑上连接同花顺，再回到首页点「重新读取」。"}
      </p>
    );
  }
  return <p>本机还没有这个月的数据。同步后可直接提问。</p>;
}

export function FirstMonthDialog({
  local,
  needsConnection,
  onDismiss,
  onEnter,
  prompt,
}: {
  local: boolean;
  needsConnection: boolean;
  onDismiss: () => void;
  onEnter: (month: string) => void;
  prompt: string | null;
}) {
  const [manual, setManual] = useState<string | null>(null);
  const month = prompt ?? manual;
  const toggle = useCallback(
    (open: boolean) => {
      if (open) {
        setManual(takeFirstMonth() ?? currentMonth());
      } else {
        setManual(null);
        onDismiss();
      }
    },
    [onDismiss]
  );
  return (
    <Dialog onOpenChange={toggle} open={month !== null}>
      <DialogTrigger asChild>
        <Button
          className="mt-3 h-12 w-full rounded-xl"
          type="button"
          variant="outline"
        >
          <CalendarDays aria-hidden className="text-success" />
          单独同步月报
        </Button>
      </DialogTrigger>
      <DialogContent className="bg-sheet max-h-[90dvh] grid-cols-[minmax(0,1fr)] gap-3 overflow-y-auto overscroll-contain rounded-2xl p-5 sm:max-w-md sm:p-6">
        <DialogTitle>单独同步月报</DialogTitle>
        <DialogDescription className="leading-6">
          只读同步所选月份，不会替换持仓。
        </DialogDescription>
        {month !== null && (
          <HistoryPicker
            local={local}
            month={month}
            needsConnection={needsConnection}
            onEnter={onEnter}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

export function HistoryDialog({
  needsConnection,
  local,
  month,
  onEnter,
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
  const modeLabel = month === allocationMode ? null : month;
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
            "h-11 gap-1.5 px-2 text-[13px] has-[>svg]:px-1 min-[361px]:has-[>svg]:px-2",
            month ? "text-success" : "text-muted-foreground font-normal"
          )}
          disabled={disabled}
          type="button"
          variant="ghost"
        >
          <CalendarDays aria-hidden className="hidden sm:block" />
          本机复盘
          {modeLabel !== null && (
            <span className="font-mono text-xs">{modeLabel}</span>
          )}
        </Button>
      </DialogTrigger>
      <DialogContent className="bg-sheet max-h-[90dvh] grid-cols-[minmax(0,1fr)] gap-3 overflow-y-auto overscroll-contain rounded-2xl p-5 sm:max-w-md sm:p-6">
        <DialogTitle>月报复盘</DialogTitle>
        <DialogDescription className="leading-6">
          只在本机复盘，不会发给 DeepSeek。
        </DialogDescription>
        {open === true && (
          <HistoryPicker
            local={local}
            month={syncPrompt ?? month}
            needsConnection={needsConnection}
            onEnter={enter}
            workspace
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
