"use client";

import { ArrowUpRight, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import type { LedgerConnection } from "./use-ledger";

const csvWarning =
  "点「替换并同步」会覆盖本机 CSV 持仓。单独同步月报会保留持仓。";

function ledgerPrompt(
  { snapshot, pending, error, reading }: LedgerConnection,
  local: boolean,
  localReview: boolean
) {
  if (pending) {
    return reading ? "正在读取本机持仓…" : "正在同步同花顺持仓…";
  }
  if (error) {
    return error;
  }
  if (!(snapshot?.authorized || local)) {
    return "请先在运行 Milo 的电脑上连接同花顺。";
  }
  if (snapshot?.source === "csv") {
    return snapshot.authorized
      ? csvWarning
      : "连接同花顺后仍可保留 CSV 持仓，单独同步月报。";
  }
  if (snapshot?.authorized) {
    return "同花顺已连接。点「同步持仓」导入当前持仓。";
  }
  return localReview
    ? "连接同花顺后，可单独同步持仓或月报。"
    : "授权后，持仓将只读同步到本机。";
}

interface SetupProps {
  ledger: LedgerConnection;
  local: boolean;
}

export function LedgerSetup({
  ledger,
  local,
  localReview,
  children,
}: SetupProps & { localReview: boolean; children?: ReactNode }) {
  const { snapshot, pending, error, refresh, replaceCsv, needsRead } = ledger;
  const connect = !needsRead && snapshot && !snapshot.authorized && local;
  const readOnly = needsRead || !snapshot?.authorized;
  const csv = snapshot?.source === "csv";
  const syncLabel = csv ? "替换并同步" : "同步持仓";
  const action = readOnly ? "重新读取" : syncLabel;
  return (
    <>
      <p className="px-2 pt-1.5 pb-5 text-base text-balance" role="status">
        {ledgerPrompt(ledger, local, localReview)}
      </p>
      {csv && !readOnly && error.length > 0 && (
        <p className="text-muted-foreground px-2 pb-4 text-sm">{csvWarning}</p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {children}
        {!pending && connect && (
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
            onClick={csv && !readOnly ? replaceCsv : refresh}
            type="button"
          >
            <RefreshCw aria-hidden />
            {action}
          </Button>
        )}
      </div>
    </>
  );
}

export function HoldingsSetupDialog({
  ledger,
  local,
  disabled,
}: SetupProps & { disabled: boolean }) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          className="text-muted-foreground h-11 px-2 text-[13px]"
          disabled={disabled}
          type="button"
          variant="link"
        >
          持仓设置
        </Button>
      </DialogTrigger>
      <DialogContent className="rounded-2xl sm:max-w-md">
        <DialogTitle>同步同花顺持仓</DialogTitle>
        <DialogDescription className="leading-6">
          同步后可以查看持仓分布和财报。已有月报可以直接复盘。
        </DialogDescription>
        <LedgerSetup ledger={ledger} local={local} localReview />
      </DialogContent>
    </Dialog>
  );
}
