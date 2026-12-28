"use client";

import { type ModelSettings, modelSettingsSchema } from "@milo/contracts";
import { CalendarDays } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { AssistantWorkspace } from "./assistant-workspace";
import { FirstMonthDialog } from "./history-dialog";
import {
  allocationMode,
  hasThsHoldings,
  readSelectedMonth,
  savedMonths,
  savedReviewMonth,
  saveSelectedMonth,
  validMonth,
  type WelcomeReport,
  welcomeReport,
  workspaceId,
} from "./history-ui";
import { LedgerSetup } from "./ledger-setup";
import { MemoryLauncher } from "./memory-dialog";
import { ModelControl, ModelForm, requestModel } from "./model-form";
import { PeriodicDialog } from "./periodic-dialog";
import { PeriodicButton, usePeriodicInbox } from "./periodic-inbox";
import { useLedger } from "./use-ledger";

interface WelcomeLinks {
  onReport?: ((month: string, question?: string) => void) | undefined;
}

function LocalControls({ onReport }: WelcomeLinks) {
  const [open, setOpen] = useState(false);
  const { unread, failed, refresh } = usePeriodicInbox();
  const show = useCallback(() => setOpen(true), []);
  const close = useCallback(() => setOpen(false), []);
  return (
    <div className="flex items-baseline gap-2">
      <MemoryLauncher />
      <PeriodicButton failed={failed} onOpen={show} unread={unread} />
      {open === true && (
        <PeriodicDialog
          command=""
          onClose={close}
          onReview={onReport}
          onSync={onReport}
          onUpdate={refresh}
        />
      )}
    </div>
  );
}

function Welcome({
  children,
  onReport,
}: WelcomeLinks & { children: ReactNode }) {
  return (
    <div className="flex min-h-full flex-col items-center justify-center px-5 pt-10 pb-[max(2.5rem,12dvh)]">
      <h1 className="milo-signature mb-9">Milo</h1>
      {children}
      <LocalControls onReport={onReport} />
    </div>
  );
}

// Only look up the monthly archive when holdings cannot open the workspace.
// Keep a resolved destination mounted while the owner retries a holdings sync.
function useSavedReview(needed: boolean, initialMode: string | null) {
  const [result, setResult] = useState<{
    month: string | null;
    failed: boolean;
  } | null>(null);
  const [requested, setRequested] = useState(initialMode !== null);
  const enter = useCallback(() => setRequested(true), []);
  const enterMonth = useCallback((month: string) => {
    if (validMonth(month)) {
      setResult({ month, failed: false });
      setRequested(true);
    }
  }, []);
  const retry = useCallback(() => setResult(null), []);
  useEffect(() => {
    if (!needed || result) {
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const rows = await savedMonths(signal);
        if (!signal.aborted) {
          setResult({
            month: savedReviewMonth(initialMode, rows),
            failed: false,
          });
        }
      } catch {
        if (!signal.aborted) {
          setResult({ month: null, failed: true });
        }
      }
    }
    void load();
    return () => controller.abort();
  }, [needed, initialMode, result]);
  return { result, requested, enter, enterMonth, retry };
}

function HoldingsChat({
  settings,
  onSave,
  local,
  initialMode,
  report,
  onReport,
  onDismiss,
  onMonth,
}: {
  report: WelcomeReport | null;
  onReport: (month: string, question?: string) => void;
  onDismiss: () => void;
  onMonth: (month: string) => void;
  settings: ModelSettings;
  onSave: (settings: ModelSettings) => void;
  local: boolean;
  initialMode: string | null;
}) {
  const ledger = useLedger(initialMode);
  const holdings = hasThsHoldings(ledger.snapshot);
  const sync = report?.kind === "sync";
  const review = useSavedReview(
    !(ledger.pending || holdings || report),
    initialMode
  );
  const month = review.result?.month ?? null;
  const enterMonth = useCallback(
    (value: string) => {
      review.enterMonth(value);
      onMonth(value);
    },
    [review.enterMonth, onMonth]
  );
  const question = report?.kind === "review" ? report.request : null;
  const openingMode = question || holdings ? initialMode : month;
  const offerMonth = sync
    ? ledger.snapshot !== null
    : review.result?.failed === false && month === null;
  const model = (
    <ModelControl local={local} onSave={onSave} settings={settings} />
  );
  if (!sync && (holdings || question || (review.requested && month !== null))) {
    return (
      <AssistantWorkspace
        initialMode={openingMode}
        initialReview={question}
        ledger={ledger}
        local={local}
        model={model}
        modelConfigured={settings.configured}
      />
    );
  }
  return (
    <Welcome onReport={onReport}>
      <div className="milo-composer bg-sheet w-full max-w-2xl rounded-[22px] border p-3 sm:p-4">
        {!settings.configured && (
          <h2 className="text-success px-2 pb-1 text-sm font-medium">
            仅使用本机复盘
          </h2>
        )}
        <LedgerSetup
          ledger={ledger}
          local={local}
          localReview={initialMode !== null}
        >
          {model}
        </LedgerSetup>
        {!(ledger.pending || review.result || sync) && (
          <p className="text-muted-foreground px-2 py-3 text-sm" role="status">
            正在读取本机月报…
          </p>
        )}
        {review.result?.failed === true && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t px-2 pt-3 text-sm">
            <p role="alert">未能读取本机月报。</p>
            <Button
              className="h-11"
              disabled={ledger.pending}
              onClick={review.retry}
              type="button"
              variant="outline"
            >
              重新读取月报
            </Button>
          </div>
        )}
        {offerMonth && !ledger.pending && (
          <FirstMonthDialog
            local={local}
            needsConnection={ledger.snapshot?.authorized === false}
            onDismiss={onDismiss}
            onEnter={sync ? enterMonth : review.enterMonth}
            prompt={sync ? report.month : null}
          />
        )}
        {month !== null && (
          <Button
            className="mt-3 h-12 w-full rounded-xl"
            disabled={ledger.pending}
            onClick={review.enter}
            type="button"
            variant="outline"
          >
            <CalendarDays aria-hidden className="text-success" />
            在本机复盘 {month} 月报
          </Button>
        )}
      </div>
    </Welcome>
  );
}

export function WorkspaceShell() {
  const [settings, setSettings] = useState<ModelSettings | null>(null);
  const [initialMode, setInitialMode] = useState(() =>
    readSelectedMonth(workspaceId)
  );
  const [report, setReport] = useState<WelcomeReport | null>(null);
  const openReport = useCallback(
    (month: string, question?: string) => {
      const entry = welcomeReport(month, question);
      if (entry) {
        setReport(entry);
        if (entry.kind === "review") {
          setInitialMode(month);
        } else if (settings?.configured) {
          // Cancelling the picker must not restart an automatic holdings import.
          setInitialMode(allocationMode);
        }
      }
    },
    [settings?.configured]
  );
  const dismiss = useCallback(() => setReport(null), []);
  const openMonth = useCallback((month: string) => {
    setReport(null);
    setInitialMode(month);
  }, []);
  const enterLocal = useCallback(() => {
    saveSelectedMonth(workspaceId, allocationMode);
    setInitialMode(allocationMode);
  }, []);
  const [failure, setFailure] = useState(false);
  const load = useCallback(async (signal?: AbortSignal) => {
    setFailure(false);
    try {
      const value = await requestModel("GET", undefined, signal);
      if (!signal?.aborted) {
        setSettings(modelSettingsSchema.parse(value));
      }
    } catch {
      if (!signal?.aborted) {
        setFailure(true);
      }
    }
  }, []);
  const retry = useCallback(() => load(), [load]);
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);
  if (!settings) {
    return (
      <Welcome>
        {failure === true && (
          <>
            <p className="text-muted-foreground text-sm" role="alert">
              未能读取模型设置，请检查本机服务。
            </p>
            <Button
              className="h-11"
              onClick={retry}
              type="button"
              variant="link"
            >
              重新连接
            </Button>
          </>
        )}
      </Welcome>
    );
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  if (!settings.configured && initialMode === null && !report) {
    return (
      <Welcome onReport={openReport}>
        {local ? (
          <div className="w-full max-w-[372px]">
            <ModelForm onSave={setSettings} settings={settings} />
          </div>
        ) : (
          <p className="text-muted-foreground text-sm">
            如需 DeepSeek 持仓问答，请在运行 Milo 的电脑上设置模型。
          </p>
        )}
        <div className="mt-5 w-full max-w-[372px] border-t pt-5 text-center">
          <Button
            className="bg-sheet h-12 w-full rounded-xl text-[15px]"
            onClick={enterLocal}
            type="button"
            variant="outline"
          >
            <CalendarDays aria-hidden className="text-success" />
            仅使用本机复盘
          </Button>
          <p className="text-muted-foreground mt-2 text-[13px] leading-5 text-pretty">
            无需 API Key。可查看已同步的持仓和月报，或连接同花顺后手动同步。
          </p>
        </div>
      </Welcome>
    );
  }
  return (
    <HoldingsChat
      initialMode={report?.kind === "sync" ? allocationMode : initialMode}
      local={local}
      onDismiss={dismiss}
      onMonth={openMonth}
      onReport={openReport}
      onSave={setSettings}
      report={report}
      settings={settings}
    />
  );
}
