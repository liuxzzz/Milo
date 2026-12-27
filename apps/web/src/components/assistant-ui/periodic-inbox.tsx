"use client";

import { Bell, BellRing } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { loadPeriodicUnread } from "./periodic-api";

interface Count {
  failed: boolean;
  unread: number | null;
}

// Keep the homepage poll independent of the inbox, the ledger and chat.
// Full reports are only fetched when the owner opens the dialog.
export function usePeriodicInbox() {
  const [state, setState] = useState<Count>({ unread: null, failed: false });
  const active = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    active.current?.abort();
    if (document.hidden) {
      active.current = null;
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    try {
      const unread = await loadPeriodicUnread(
        AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)])
      );
      if (!controller.signal.aborted) {
        setState({ unread, failed: false });
      }
    } catch {
      if (!controller.signal.aborted) {
        setState({ unread: null, failed: true });
      }
    } finally {
      if (active.current === controller) {
        active.current = null;
      }
    }
  }, []);
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      active.current?.abort();
    };
  }, [refresh]);
  return { ...state, refresh };
}

export function PeriodicButton({
  unread,
  failed,
  onOpen,
  disabled,
}: Count & {
  onOpen: () => void;
  disabled?: boolean;
}) {
  const hasUnread = unread !== null && unread > 0;
  const Icon = hasUnread ? BellRing : Bell;
  const count = unread === null ? "" : `${unread} 条未读提醒`;
  const status = failed ? "未读数量暂不可用" : count;
  const label = status ? `定期复盘，${status}` : "定期复盘";
  return (
    <Button
      aria-haspopup="dialog"
      aria-label={label}
      className={cn(
        "min-h-11 min-w-11 gap-1.5 text-[13px] font-normal has-[>svg]:px-2",
        hasUnread ? "text-success" : "text-muted-foreground"
      )}
      disabled={disabled}
      onClick={onOpen}
      title={label}
      type="button"
      variant="ghost"
    >
      <Icon aria-hidden />
      <span className="hidden sm:inline">定期复盘</span>
      <span aria-atomic="true" aria-live="polite" className="sr-only">
        {status}
      </span>
      {hasUnread === true && (
        <span
          aria-hidden
          className="bg-success min-w-5 rounded-full px-1 text-xs leading-5 text-white tabular-nums"
        >
          {unread > 99 ? "99+" : String(unread)}
        </span>
      )}
      {failed === true && (
        <span aria-hidden className="text-destructive font-medium">
          !
        </span>
      )}
    </Button>
  );
}
