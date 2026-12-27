"use client";

import { type ModelSettings, modelSettingsSchema } from "@milo/contracts";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { AssistantWorkspace } from "./assistant-workspace";
import { MemoryLauncher } from "./memory-dialog";
import { ModelControl, ModelForm, requestModel } from "./model-form";
import { PeriodicDialog } from "./periodic-dialog";
import { PeriodicButton, usePeriodicInbox } from "./periodic-inbox";
import { useLedger } from "./use-ledger";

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

function HoldingsChat({
  settings,
  onSave,
  local,
}: {
  settings: ModelSettings;
  onSave: (settings: ModelSettings) => void;
  local: boolean;
}) {
  const ledger = useLedger();
  const { snapshot, pending, error, refresh } = ledger;
  const model = (
    <ModelControl local={local} onSave={onSave} settings={settings} />
  );
  if (snapshot?.source === "ths" && snapshot.importedAt) {
    return <AssistantWorkspace ledger={ledger} local={local} model={model} />;
  }
  const connect = snapshot && !snapshot.authorized;
  const csv = snapshot?.source === "csv";
  let prompt = "授权后，持仓将只读同步到本机。";
  if (pending) {
    prompt = snapshot ? "正在同步同花顺持仓…" : "正在读取本机持仓…";
  } else if (error) {
    prompt = error;
  } else if (connect && !local) {
    prompt = "请先在运行 Milo 的电脑上连接同花顺。";
  } else if (csv && !connect) {
    prompt = "同步将替换本机当前的 CSV 持仓。";
  } else if (snapshot?.source === "ths" && !connect) {
    prompt = "已同步同花顺，账本中暂无持仓。";
  }
  return (
    <Welcome>
      <div className="milo-composer bg-sheet w-full max-w-2xl rounded-[22px] border p-3 sm:p-4">
        <p className="px-2 pt-1.5 pb-5 text-base text-balance" role="status">
          {prompt}
        </p>
        {csv && error.length > 0 && (
          <p className="text-muted-foreground px-2 pb-4 text-sm">
            同步将替换本机当前的 CSV 持仓。
          </p>
        )}
        <div className="flex items-center justify-between gap-2">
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
              {csv ? "替换并同步" : "重新同步"}
            </Button>
          )}
        </div>
      </div>
    </Welcome>
  );
}

export function WorkspaceShell() {
  const [settings, setSettings] = useState<ModelSettings | null>(null);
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
  if (!settings.configured) {
    return (
      <Welcome>
        {local ? (
          <div className="w-full max-w-[372px]">
            <ModelForm onSave={setSettings} settings={settings} />
          </div>
        ) : (
          <p className="text-muted-foreground text-sm">
            请先在运行 Milo 的电脑上设置模型。
          </p>
        )}
      </Welcome>
    );
  }
  return (
    <HoldingsChat local={local} onSave={setSettings} settings={settings} />
  );
}
