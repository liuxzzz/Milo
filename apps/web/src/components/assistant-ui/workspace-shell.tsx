"use client";

import { type ModelSettings, modelSettingsSchema } from "@milo/contracts";
import { ArrowUpRight, CalendarDays, RefreshCw } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { AssistantWorkspace } from "./assistant-workspace";
import {
  allocationMode,
  readSelectedMonth,
  saveSelectedMonth,
  workspaceId,
} from "./history-ui";
import { MemoryLauncher } from "./memory-dialog";
import { ModelControl, ModelForm, requestModel } from "./model-form";
import { PeriodicDialog } from "./periodic-dialog";
import { PeriodicButton, usePeriodicInbox } from "./periodic-inbox";
import { type LedgerConnection, useLedger } from "./use-ledger";

function LocalControls() {
  const [open, setOpen] = useState(false);
  const { unread, failed, refresh } = usePeriodicInbox();
  const show = useCallback(() => setOpen(true), []);
  const close = useCallback(() => setOpen(false), []);
  return (
    <div className="flex items-baseline gap-2">
      <MemoryLauncher />
      <PeriodicButton failed={failed} onOpen={show} unread={unread} />
      {open === true && (
        <PeriodicDialog command="" onClose={close} onUpdate={refresh} />
      )}
    </div>
  );
}

function Welcome({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-full flex-col items-center justify-center px-5 pt-10 pb-[max(2.5rem,12dvh)]">
      <h1 className="milo-signature mb-9">Milo</h1>
      {children}
      <LocalControls />
    </div>
  );
}

function ledgerPrompt(
  { snapshot, pending, error }: LedgerConnection,
  local: boolean,
  initialMode: string | null
) {
  if (pending) {
    return snapshot ? "正在同步同花顺持仓…" : "正在读取本机持仓…";
  }
  if (error) {
    return error;
  }
  if (!(snapshot?.authorized || local)) {
    return "请先在运行 Milo 的电脑上连接同花顺。";
  }
  if (snapshot?.source === "csv") {
    return snapshot.authorized
      ? "同步将替换本机当前的 CSV 持仓。"
      : "连接同花顺后，需确认替换当前的 CSV 持仓。";
  }
  if (snapshot?.authorized) {
    return "同花顺已连接。点「同步持仓」导入当前持仓，再按需同步月报。";
  }
  return initialMode
    ? "连接同花顺后，点「同步持仓」将持仓只读导入本机。"
    : "授权后，持仓将只读同步到本机。";
}

function HoldingsChat({
  settings,
  onSave,
  local,
  initialMode,
}: {
  settings: ModelSettings;
  onSave: (settings: ModelSettings) => void;
  local: boolean;
  initialMode: string | null;
}) {
  const ledger = useLedger(initialMode);
  const { snapshot, pending, error, refresh } = ledger;
  const model = (
    <ModelControl local={local} onSave={onSave} settings={settings} />
  );
  if (snapshot?.source === "ths" && snapshot.importedAt) {
    return (
      <AssistantWorkspace
        initialMode={initialMode}
        ledger={ledger}
        local={local}
        model={model}
        modelConfigured={settings.configured}
      />
    );
  }
  const connect = snapshot && !snapshot.authorized;
  const csv = snapshot?.source === "csv";
  const syncLabel = csv ? "替换并同步" : "同步持仓";
  return (
    <Welcome>
      <div className="milo-composer bg-sheet w-full max-w-2xl rounded-[22px] border p-3 sm:p-4">
        {!settings.configured && (
          <h2 className="text-success px-2 pb-1 text-sm font-medium">
            仅使用本机复盘
          </h2>
        )}
        <p className="px-2 pt-1.5 pb-5 text-base text-balance" role="status">
          {ledgerPrompt(ledger, local, initialMode)}
        </p>
        {csv && error.length > 0 && (
          <p className="text-muted-foreground px-2 pb-4 text-sm">
            同步将替换本机当前的 CSV 持仓。
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {model}
          {!pending && connect && local && (
            <Button asChild className="h-11 rounded-full">
              <a href="/api/ledger/connect">
                连接同花顺
                <ArrowUpRight aria-hidden />
              </a>
            </Button>
          )}
          {!(pending || connect) && (
            <Button
              className="h-11 rounded-full"
              onClick={refresh}
              type="button"
            >
              <RefreshCw aria-hidden />
              {snapshot ? syncLabel : "重新读取"}
            </Button>
          )}
        </div>
      </div>
    </Welcome>
  );
}

export function WorkspaceShell() {
  const [settings, setSettings] = useState<ModelSettings | null>(null);
  const [initialMode, setInitialMode] = useState(() =>
    readSelectedMonth(workspaceId)
  );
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
  if (!settings.configured && initialMode === null) {
    return (
      <Welcome>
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
      initialMode={initialMode}
      local={local}
      onSave={setSettings}
      settings={settings}
    />
  );
}
