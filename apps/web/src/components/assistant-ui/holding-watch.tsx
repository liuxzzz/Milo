"use client";
import type {
  HoldingAlert,
  HoldingChange,
  HoldingInbox,
  WatchStatus,
} from "@milo/contracts";
import { ChevronRight } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  type AlertRequest,
  sourceTime,
  watchAction,
  watchFinding,
  watchSummary,
} from "./holding-watch-ui";
import { PeriodicRequestError } from "./periodic-api";

export function WatchSummary({
  watch,
  onOpen,
}: {
  watch: WatchStatus | undefined;
  onOpen: () => void;
}) {
  const unread = watch?.unread ?? 0;
  const status = watchSummary(watch);
  return (
    <Button
      className="h-auto min-h-14 w-full gap-2 px-3 py-2 text-left whitespace-normal"
      onClick={onOpen}
      type="button"
      variant="outline"
    >
      <span className="min-w-0 flex-1 space-y-1">
        <span className="block text-sm">持仓变化提醒</span>
        <span className="text-muted-foreground block text-xs font-normal">
          {status}
        </span>
      </span>
      {unread > 0 && (
        <span className="text-success text-xs">{unread} 条未读</span>
      )}
      <ChevronRight aria-hidden className="text-muted-foreground size-4" />
    </Button>
  );
}

interface Props {
  command: string;
  onBack: () => void;
  onUpdate: () => void;
  onWriting: (busy: boolean) => void;
}
function useAlerts({ command, onUpdate, onWriting }: Props) {
  const [inbox, setInbox] = useState<HoldingInbox | null>(null);
  const [stack, setStack] = useState<string[]>([]);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(true);
  const active = useRef<AbortController | null>(null);
  const run = useCallback(
    async (action: AlertRequest) => {
      if (active.current) {
        return;
      }
      const controller = new AbortController();
      active.current = controller;
      const writing = action.kind !== "load";
      onWriting(writing);
      setBusy(true);
      setError("");
      setNotice("");
      try {
        const data = await watchAction(
          action,
          AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])
        );
        if (!controller.signal.aborted) {
          setInbox(data.inbox);
          setStack(data.stack);
          setConfirm(data.confirm);
          setNotice(data.notice);
          onUpdate();
        }
      } catch (cause) {
        if (!controller.signal.aborted) {
          setError(
            cause instanceof PeriodicRequestError
              ? cause.message
              : "暂时无法确认持仓提醒，请重新载入。"
          );
          setConfirm(false);
        }
      } finally {
        if (active.current === controller) {
          active.current = null;
          setBusy(false);
          onWriting(false);
        }
      }
    },
    [onUpdate, onWriting]
  );
  useEffect(() => {
    void run({ kind: "load", stack: [], command });
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [run, command]);
  const reload = useCallback(() => run({ kind: "load", stack: [] }), [run]);
  useEffect(() => {
    if (!inbox?.watch.pending || stack.length || busy || confirm || error) {
      return;
    }
    const handle = window.setTimeout(reload, 5000);
    return () => window.clearTimeout(handle);
  }, [inbox, busy, confirm, error, reload, stack.length]);
  const read = useCallback(
    (item: HoldingAlert) => {
      void run({ kind: "read", item, stack });
    },
    [run, stack]
  );
  const save = useCallback(() => {
    if (inbox && confirm) {
      void run({ kind: "save", watch: inbox.watch });
    }
  }, [run, inbox, confirm]);
  const toggle = useCallback(() => {
    setNotice("");
    setConfirm((v) => !v);
  }, []);
  const previous = useCallback(
    () => run({ kind: "load", stack: stack.slice(0, -1) }),
    [run, stack]
  );
  const next = useCallback(() => {
    if (inbox?.before) {
      void run({ kind: "load", stack: [...stack, inbox.before] });
    }
  }, [run, stack, inbox]);
  return {
    inbox,
    read,
    save,
    toggle,
    reload,
    previous,
    next,
    confirm,
    error,
    notice,
    busy,
    page: stack.length + 1,
  };
}
type Alerts = ReturnType<typeof useAlerts>;
function changeText(item: HoldingChange) {
  if (item.before === null) {
    return `仅本次列出，数量 ${item.after}`;
  }
  if (item.after === null) {
    return `仅上次列出，原数量 ${item.before}`;
  }
  return `数量 ${item.before} → ${item.after}`;
}
// Masking can give distinct rows identical labels. The order of examples
// inside an immutable alert never changes, including after marking it read.
function examples<T>(id: string, rows: T[]) {
  return rows.map((row, position) => ({ row, key: `${id}-${position}` }));
}
function Alert({ item, read }: { item: HoldingAlert; read: Alerts["read"] }) {
  const mark = useCallback(() => read(item), [item, read]);
  const { check, changes, crossings } = item.result;
  const omitted =
    check.changes + check.crossings - changes.length - crossings.length;
  return (
    <details className="border-t">
      <summary className="focus-visible:outline-ring min-h-11 cursor-pointer rounded-sm py-3 font-medium focus-visible:outline-2">
        {sourceTime(item.current)} · {item.source === "ths" ? "同花顺" : "CSV"}
        {item.readAt === null && (
          <span className="text-success ml-2 text-xs">未读</span>
        )}
        <span className="text-muted-foreground mt-1 block font-normal">
          数量或列表变化 {check.changes} 项 · 新超限 {check.crossings} 项
        </span>
      </summary>
      <div className="space-y-2 pb-3">
        <p>
          上次导入 {sourceTime(item.previous)}。{watchFinding(check)}
        </p>
        <ul className="divide-y">
          {examples(`${item.id}-limit`, crossings).map(({ row, key }) => (
            <li className="space-y-1 py-2" key={key}>
              <p className="font-medium">
                <bdi>
                  {row.name} {row.symbol}
                </bdi>{" "}
                · {row.currency} {row.fund ? "基金" : "股票"}
              </p>
              <p>
                同币种持仓占比 {row.before}% → {row.after}%，超过核对时的{" "}
                {row.limit}% 上限。
              </p>
            </li>
          ))}
          {examples(`${item.id}-change`, changes).map(({ row, key }) => (
            <li className="space-y-1 py-2" key={key}>
              <p className="font-medium">
                账户 {row.account} ·{" "}
                <bdi>
                  {row.name} {row.symbol}
                </bdi>{" "}
                · {row.currency ?? "币种未知"}
              </p>
              <p>{changeText(row)}</p>
              <p className="text-muted-foreground text-xs">
                数据时间 {sourceTime(row.from)} 至 {sourceTime(row.to)}
              </p>
            </li>
          ))}
        </ul>
        {omitted > 0 && <p>另有 {omitted} 项未展开。</p>}
        <p className="text-muted-foreground">
          账户编号按本次导入排列。仅列出快照差异，未列出不等于数量为零。买卖、分红或拆股等原因请查原始流水。
        </p>
        {item.readAt === null && (
          <Button
            className="min-h-11"
            onClick={mark}
            type="button"
            variant="outline"
          >
            标记已读
          </Button>
        )}
      </div>
    </details>
  );
}
function Plan({ alerts, watch }: { alerts: Alerts; watch: WatchStatus }) {
  const status = watchSummary(watch);
  const action = watch.enabled ? "关闭提醒" : "开启提醒";
  const button = alerts.confirm ? "取消" : action;
  const prompt = watch.enabled
    ? "关闭后不再核对之后的导入。重新开启时以当时的持仓为起点，历史提醒会保留。"
    : "以当前持仓为起点。以后每次同步或导入 CSV 后，自动核对同来源、同账户的相邻持仓。不会自动连接同花顺。";
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <p className="font-medium">{status}</p>
      {watch.last !== null && <p>{watchFinding(watch.last)}</p>}
      <p className="text-muted-foreground">
        核对数量与持仓列表变化，需要明确且递增的数据时间。持仓范围一致、同币种估值时点一致、币种和市值齐全时，按同花顺同币种持仓总市值核对已保存的最严单项上限，仅新超限时提醒。
      </p>
      {alerts.confirm === true && <p>{prompt}</p>}
      <div className="flex flex-wrap gap-2">
        {alerts.confirm === true && (
          <Button className="min-h-11" onClick={alerts.save} type="button">
            {watch.enabled ? "确认关闭" : "确认开启"}
          </Button>
        )}
        <Button
          className="min-h-11"
          onClick={alerts.toggle}
          type="button"
          variant="outline"
        >
          {button}
        </Button>
      </div>
    </div>
  );
}
export function HoldingWatch(props: Props) {
  const alerts = useAlerts(props);
  const { inbox, error, busy, notice, page, confirm } = alerts;
  const status = busy ? "正在核对持仓提醒…" : notice;
  return (
    <section
      aria-label="持仓变化提醒"
      className="space-y-3 text-[13px] leading-5 wrap-anywhere tabular-nums"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          className="min-h-11 px-2"
          disabled={busy}
          onClick={props.onBack}
          type="button"
          variant="ghost"
        >
          返回定期复盘
        </Button>
        <Button
          className="min-h-11"
          disabled={busy || confirm}
          onClick={alerts.reload}
          type="button"
          variant="ghost"
        >
          {error ? "载入最新版" : "刷新"}
        </Button>
      </div>
      <p className="text-success empty:hidden" role="status">
        {status}
      </p>
      {error !== "" && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
      {inbox !== null && (
        <fieldset
          className="min-w-0 space-y-3"
          disabled={busy || error.length > 0}
        >
          <Plan alerts={alerts} watch={inbox.watch} />
          {!confirm && (
            <>
              <h3 className="font-medium">
                持仓变化提醒 · {inbox.watch.unread} 条未读
              </h3>
              {inbox.items.length === 0 && (
                <p className="text-muted-foreground">还没有持仓变化提醒。</p>
              )}
              {inbox.items.map((item) => (
                <Alert item={item} key={item.id} read={alerts.read} />
              ))}
              {(page > 1 || inbox.before !== null) && (
                <div className="flex items-center justify-between">
                  <Button
                    className="min-h-11"
                    disabled={page === 1}
                    onClick={alerts.previous}
                    type="button"
                    variant="ghost"
                  >
                    上一页
                  </Button>
                  第 {page} 页
                  <Button
                    className="min-h-11"
                    disabled={!inbox.before}
                    onClick={alerts.next}
                    type="button"
                    variant="ghost"
                  >
                    下一页
                  </Button>
                </div>
              )}
            </>
          )}
        </fieldset>
      )}
    </section>
  );
}
