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

type WorkspaceLinks = Pick<
  PickerProps,
  "hasHoldings" | "onMemory" | "onPeriodic"
>;

function HistoryPicker({
  local,
  month,
  onEnter,
  workspace,
  needsConnection = false,
}: Pick<PickerProps, "local" | "month" | "onEnter"> & {
  workspace?: WorkspaceLinks;
  needsConnection?: boolean;
}) {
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
          跨月复盘可按区间核对缺少的月份和同步进度。
        </p>
      </div>
      <SavedMonths
        choose={choose}
        rows={rows}
        selected={selected}
        syncing={syncing}
      />
      <div
        aria-live="polite"
        className="text-muted-foreground border-border border-t pt-4 text-sm leading-6 tabular-nums"
      >
        {!valid && <p>请选择不晚于 {latest} 的月份（北京时间）。</p>}
        {!(rows || error) && <p>正在读取本机记录…</p>}
        {rows !== null && valid && (
          <MonthStatus
            local={local}
            needsConnection={needsConnection}
            summary={summary}
          />
        )}
        {error.length > 0 && <p className="text-destructive">{error}</p>}
      </div>
      {workspace !== undefined &&
        summary !== undefined &&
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
      {workspace !== undefined && summary !== undefined && valid === true && (
        <TradePrices key={summary.month} month={summary.month} />
      )}
      {workspace !== undefined && (
        <ReviewLinks {...workspace} allocation={allocation} syncing={syncing} />
      )}
    </>
  );
}

function SavedMonths({
  rows,
  selected,
  syncing,
  choose,
}: {
  rows: ThsMonthSummary[] | null;
  selected: string;
  syncing: boolean;
  choose: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  if (!rows?.length) {
    return null;
  }
  return (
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

function ReviewLinks({
  hasHoldings,
  onMemory,
  onPeriodic,
  allocation,
  syncing,
}: WorkspaceLinks & { allocation: () => void; syncing: boolean }) {
  return (
    <>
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
            目标、期限、风险偏好与原则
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
            日报、周报、月报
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
            选中持仓可试算目标仓位。问「持仓财报」查看本机已收录的披露，也可以为持仓公司新建跟踪委托。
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
            问「交易时间线」或「最近一次清仓的交易时间线」。选中股票卖出，可试算「假如当时没卖」。核对清仓成本需要从建仓到清仓的完整流水。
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
      <DialogContent className="max-h-[90dvh] grid-cols-[minmax(0,1fr)] gap-3 overflow-y-auto rounded-2xl p-5 sm:max-w-md sm:p-7">
        <DialogTitle>单独同步月报</DialogTitle>
        <DialogDescription className="leading-6">
          只读取所选月份的账本记录，不会替换持仓。同步后可在本机查流水和盈亏，无需模型密钥。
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
      <DialogContent className="max-h-[90dvh] grid-cols-[minmax(0,1fr)] gap-3 overflow-y-auto rounded-2xl p-5 sm:max-w-md sm:p-7">
        <DialogTitle>同花顺账本复盘</DialogTitle>
        <DialogDescription className="leading-6">
          复盘问题和账本数据留在本机，不会发给 DeepSeek。
        </DialogDescription>
        {open === true && (
          <HistoryPicker
            local={local}
            month={syncPrompt ?? month}
            onEnter={enter}
            workspace={{ hasHoldings, onMemory: memory, onPeriodic: periodic }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
