"use client";

import type {
  PeriodicCadence,
  PeriodicEdition,
  PeriodicInbox,
  SavePeriodicPlan,
} from "@milo/contracts";
import { isHoldingWatchRequest } from "@milo/domain";
import { ChevronRight } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { HoldingWatch, WatchSummary } from "./holding-watch";
import {
  loadPeriodicInbox,
  markPeriodicRead,
  PeriodicRequestError,
  savePeriodicPlan,
} from "./periodic-api";
import { PlanEditor, PlanSummary } from "./periodic-plan";
import {
  EditionTitle,
  type PeriodicLinks,
  PeriodicReport,
} from "./periodic-report";
import {
  applyRead,
  commandDraft,
  planChanged,
  planDraft,
  planLabels,
  updatePlan,
  watchPeriodicInbox,
} from "./periodic-ui";
import { useDialogFocus } from "./use-dialog-focus";

interface Props extends PeriodicLinks {
  command: string;
  onClose: () => void;
  onUpdate: () => void;
}
type View =
  | { kind: "list" }
  | { kind: "watch"; command: string }
  | { kind: "edit"; draft: SavePeriodicPlan }
  | { kind: "report"; item: PeriodicEdition };
type Request =
  | { kind: "load"; cursors: string[]; command?: string }
  | { kind: "save"; draft: SavePeriodicPlan; inbox: PeriodicInbox }
  | { kind: "read"; item: PeriodicEdition; inbox: PeriodicInbox };
const progress = {
  load: "正在读取定期复盘…",
  save: "正在保存计划…",
  read: "正在标记已读…",
};
const list: View = { kind: "list" };

async function execute(action: Request, signal: AbortSignal) {
  if (action.kind === "load") {
    const inbox = await loadPeriodicInbox(
      action.cursors.at(-1) ?? null,
      signal
    );
    if (inbox.before && action.cursors.includes(inbox.before)) {
      throw new PeriodicRequestError("历史记录已变化，请载入最新版。");
    }
    if (action.command && isHoldingWatchRequest(action.command)) {
      const view: View = { kind: "watch", command: action.command };
      return { inbox, view, notice: "" };
    }
    const draft = commandDraft(action.command ?? "", inbox.plans);
    const view: View = draft ? { kind: "edit", draft } : list;
    return {
      inbox,
      view,
      notice: draft ? "已按你的提问预填，确认后才会生效。" : "",
    };
  }
  if (action.kind === "save") {
    const plan = await savePeriodicPlan(action.draft, signal);
    return {
      inbox: updatePlan(action.inbox, plan),
      view: list,
      notice: `${planLabels[plan.cadence]}计划已${plan.enabled ? "保存" : "关闭"}。`,
    };
  }
  const item = await markPeriodicRead(action.item, signal);
  const view: View = { kind: "report", item };
  return {
    inbox: applyRead(action.inbox, item),
    view,
    notice: "已标记为已读。",
  };
}

function useReports(command: string, onUpdate: () => void) {
  const [inbox, setInbox] = useState<PeriodicInbox | null>(null);
  const [view, setView] = useState<View>(list);
  const [cursors, setCursors] = useState<string[]>([]);
  const [pending, setPending] = useState<Request["kind"] | null>("load");
  const [error, setError] = useState("");
  const [refreshFailed, setRefreshFailed] = useState(false);
  const stopPoll = useRef<(() => void) | null>(null);
  const [notice, setNotice] = useState("");
  const active = useRef<AbortController | null>(null);
  const run = useCallback(
    async (action: Request) => {
      if (active.current) {
        return;
      }
      stopPoll.current?.();
      setRefreshFailed(false);
      const controller = new AbortController();
      active.current = controller;
      setPending(action.kind);
      setError("");
      setNotice("");
      try {
        const data = await execute(
          action,
          AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])
        );
        if (controller.signal.aborted) {
          return;
        }
        setInbox(data.inbox);
        setView(data.view);
        setNotice(data.notice);
        if (action.kind === "load") {
          setCursors(action.cursors);
        }
        onUpdate();
      } catch (cause) {
        if (!controller.signal.aborted) {
          setError(
            cause instanceof PeriodicRequestError
              ? cause.message
              : "无法核对本机复盘状态，请载入最新版。"
          );
        }
      } finally {
        if (active.current === controller) {
          active.current = null;
          setPending(null);
        }
      }
    },
    [onUpdate]
  );
  useEffect(() => {
    void run({ kind: "load", cursors: [], command });
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [command, run]);
  useEffect(() => {
    if (!inbox || pending || error || view.kind !== "list" || cursors.length) {
      return;
    }
    const stop = watchPeriodicInbox(inbox, (page) => {
      setRefreshFailed(page === null);
      if (page) {
        setInbox(page);
        if (page.unread !== inbox.unread) {
          onUpdate();
        }
      }
    });
    stopPoll.current = stop;
    return () => {
      stop();
      stopPoll.current = null;
    };
  }, [inbox, pending, error, view.kind, cursors.length, onUpdate]);
  const reload = useCallback(() => run({ kind: "load", cursors: [] }), [run]);
  const previous = useCallback(
    () => run({ kind: "load", cursors: cursors.slice(0, -1) }),
    [cursors, run]
  );
  const next = useCallback(() => {
    if (inbox?.before) {
      void run({ kind: "load", cursors: [...cursors, inbox.before] });
    }
  }, [cursors, run, inbox]);
  const edit = useCallback(
    (cadence: PeriodicCadence) => {
      if (inbox) {
        stopPoll.current?.();
        setRefreshFailed(false);
        setNotice("");
        setView({ kind: "edit", draft: planDraft(cadence, inbox.plans) });
      }
    },
    [inbox]
  );
  const save = useCallback(
    (draft: SavePeriodicPlan) => {
      if (inbox && planChanged(draft, inbox.plans)) {
        void run({ kind: "save", draft, inbox });
      }
    },
    [inbox, run]
  );
  const read = useCallback(
    (item: PeriodicEdition) => {
      if (inbox) {
        void run({ kind: "read", item, inbox });
      }
    },
    [inbox, run]
  );
  const open = useCallback((item: PeriodicEdition) => {
    stopPoll.current?.();
    setRefreshFailed(false);
    setNotice("");
    setView({ kind: "report", item });
  }, []);
  const watch = useCallback(() => {
    stopPoll.current?.();
    setRefreshFailed(false);
    setNotice("");
    setView({ kind: "watch", command: "" });
  }, []);
  const back = useCallback(() => {
    setNotice("");
    setView(list);
  }, []);
  return {
    inbox,
    view,
    pending,
    refreshFailed,
    notice,
    error,
    reload,
    previous,
    next,
    page: cursors.length + 1,
    edit,
    save,
    read,
    open,
    watch,
    back,
  };
}
type Reports = ReturnType<typeof useReports>;

function Entry({
  item,
  open,
}: {
  item: PeriodicEdition;
  open: Reports["open"];
}) {
  const show = useCallback(() => open(item), [item, open]);
  const pending = item.body.kind === "missing";
  const alert = item.alert && !item.readAt;
  const status = item.readAt ? "已读" : "未提醒";
  return (
    <li>
      <Button
        className="h-auto min-h-14 w-full justify-between px-2 py-2.5 text-left font-normal whitespace-normal has-[>svg]:px-2"
        onClick={show}
        type="button"
        variant="ghost"
      >
        <span className="min-w-0 flex-1 space-y-1">
          <EditionTitle item={item} />
          <span className="text-muted-foreground flex flex-wrap items-center gap-x-2 text-xs leading-5">
            {alert ? (
              <span className="text-success font-medium">未读</span>
            ) : (
              <span>{status}</span>
            )}
            <span>{pending ? "待补同步" : "查看报告"}</span>
          </span>
        </span>
        <ChevronRight aria-hidden className="text-muted-foreground size-4" />
      </Button>
    </li>
  );
}

function InboxList({
  reports,
  inbox,
}: {
  reports: Reports;
  inbox: PeriodicInbox;
}) {
  const { edit, reload, previous, next, page, open, refreshFailed } = reports;
  const { items, plans, before, unread } = inbox;
  return (
    <>
      <section aria-label="复盘计划" className="divide-y rounded-lg border p-1">
        <PlanSummary cadence="daily" onEdit={edit} plans={plans} />
        <PlanSummary cadence="weekly" onEdit={edit} plans={plans} />
        <PlanSummary cadence="monthly" onEdit={edit} plans={plans} />
      </section>
      <WatchSummary onOpen={reports.watch} watch={inbox.watch} />
      <section>
        <div className="flex flex-wrap items-center justify-between gap-x-3">
          <h3 className="font-medium">
            定期报告{" "}
            <span className="text-muted-foreground ml-1 text-xs font-normal">
              {unread - (inbox.watch?.unread ?? 0)} 条未读提醒
            </span>
          </h3>
          <Button
            className="min-h-11 px-2 text-[13px]"
            onClick={reload}
            type="button"
            variant="ghost"
          >
            刷新
          </Button>
        </div>
        {refreshFailed === true && (
          <p
            className="text-muted-foreground mb-2 text-[13px] leading-5"
            role="status"
          >
            自动刷新暂时失败，仍显示上次结果。稍后会自动重试。
          </p>
        )}
        {items.length ? (
          <ul className="divide-y border-t">
            {items.map((item) => (
              <Entry item={item} key={item.id} open={open} />
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground border-t py-4 text-sm">
            暂无定期复盘记录。
          </p>
        )}
        {(page > 1 || before !== null) && (
          <div className="flex flex-wrap items-center justify-between border-t pt-2">
            <span className="text-muted-foreground text-xs">第 {page} 页</span>
            <div className="flex gap-1">
              <Button
                className="min-h-11 px-2"
                disabled={page === 1}
                onClick={previous}
                type="button"
                variant="ghost"
              >
                上一页
              </Button>
              <Button
                className="min-h-11 px-2"
                disabled={!before}
                onClick={next}
                type="button"
                variant="ghost"
              >
                下一页
              </Button>
            </div>
          </div>
        )}
      </section>
    </>
  );
}

function Contents({
  reports,
  onReview,
  onSync,
}: PeriodicLinks & { reports: Reports }) {
  const { view, inbox, back, read, save } = reports;
  if (!inbox) {
    return null;
  }
  if (view.kind === "edit") {
    return (
      <PlanEditor
        initial={view.draft}
        onCancel={back}
        onSave={save}
        plans={inbox.plans}
      />
    );
  }
  if (view.kind === "report") {
    return (
      <PeriodicReport
        item={view.item}
        onBack={back}
        onRead={read}
        onReview={onReview}
        onSync={onSync}
      />
    );
  }
  return <InboxList inbox={inbox} reports={reports} />;
}

export function PeriodicDialog({
  command,
  onClose,
  onUpdate,
  onReview,
  onSync,
}: Props) {
  const reports = useReports(command, onUpdate);
  const { pending, error, notice, reload, view, page } = reports;
  const [watchWriting, setWatchWriting] = useState(false);
  const writing = watchWriting || pending === "save" || pending === "read";
  const title = useRef<HTMLHeadingElement>(null);
  const focus = useDialogFocus(command);
  const change = useCallback(
    (open: boolean) => {
      if (!(open || writing)) {
        onClose();
      }
    },
    [onClose, writing]
  );
  const review = useCallback(
    (month: string, question: string) => {
      onClose();
      onReview?.(month, question);
    },
    [onClose, onReview]
  );
  const sync = useCallback(
    (month: string) => {
      onClose();
      onSync?.(month);
    },
    [onClose, onSync]
  );
  const location = error || `${view.kind}-${page}`;
  const status = pending ? progress[pending] : notice;
  useEffect(() => {
    if (location) {
      title.current?.focus();
    }
  }, [location]);
  return (
    <Dialog onOpenChange={change} open>
      <DialogContent
        {...focus}
        className="bg-sheet max-h-[90dvh] grid-cols-[minmax(0,1fr)] gap-3 overflow-y-auto overscroll-contain rounded-2xl p-5 sm:p-7"
        showCloseButton={!writing}
      >
        <DialogTitle
          className="scroll-mt-6 pr-9 text-xl outline-none"
          ref={title}
          tabIndex={-1}
        >
          {view.kind === "watch" ? "持仓变化提醒" : "定期复盘"}
        </DialogTitle>
        <DialogDescription className="text-[13px] leading-5">
          按北京时间核对已导入的本机数据。只在 Milo 内提醒，不发送系统通知。
        </DialogDescription>
        <p className="text-success text-sm empty:hidden" role="status">
          {status}
        </p>
        {error.length > 0 && (
          <>
            <p className="text-destructive text-sm leading-6" role="alert">
              {error}
            </p>
            <Button
              className="min-h-11"
              disabled={pending !== null}
              onClick={reload}
              type="button"
              variant="outline"
            >
              载入最新版
            </Button>
          </>
        )}
        <fieldset
          className="min-w-0 space-y-3"
          disabled={pending !== null || error.length > 0}
        >
          {view.kind === "watch" ? (
            <HoldingWatch
              command={view.command}
              onBack={reload}
              onUpdate={onUpdate}
              onWriting={setWatchWriting}
            />
          ) : (
            <Contents
              onReview={onReview ? review : undefined}
              onSync={onSync ? sync : undefined}
              reports={reports}
            />
          )}
        </fieldset>
      </DialogContent>
    </Dialog>
  );
}
