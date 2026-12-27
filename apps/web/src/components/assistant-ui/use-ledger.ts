import type { LedgerStatus } from "@milo/contracts";
import { useCallback, useEffect, useState } from "react";
import {
  localHoldingsNotice,
  readHoldingsStatus,
  submitHoldingsSync,
} from "@/lib/holdings-sync";
import { shouldImportOnOpen } from "./history-ui";

function consumeCallback() {
  const url = new URL(location.href);
  const callback = url.searchParams.get("ledger");
  if (callback) {
    url.searchParams.delete("ledger");
    history.replaceState(history.state, "", url);
  }
  return callback;
}
export function useLedger(initialMode: string | null) {
  const [snapshot, setSnapshot] = useState<LedgerStatus | null>(null);
  const [operation, setOperation] = useState<"read" | "sync" | null>("read");
  const [error, setError] = useState("");
  const [needsRead, setNeedsRead] = useState(false);
  const pending = operation !== null;

  const read = useCallback(async (signal?: AbortSignal, notice = "") => {
    setOperation("read");
    setError("");
    try {
      const value = await readHoldingsStatus(signal);
      if (signal?.aborted) {
        return;
      }
      setSnapshot(value);
      setNeedsRead(false);
      const callback = consumeCallback();
      if (callback === "error") {
        setSnapshot({ ...value, authorized: false });
        setError("未能完成同花顺授权，请重新连接。");
      } else if (notice) {
        setError(notice + localHoldingsNotice(value));
      }
      return { value, callback };
    } catch {
      if (!signal?.aborted) {
        setNeedsRead(true);
        setError(`${notice}未能读取本机持仓，请先重新读取并核对记录。`);
      }
    } finally {
      if (!signal?.aborted) {
        setOperation(null);
      }
    }
  }, []);

  const sync = useCallback(
    async (allowReplacement = false, signal?: AbortSignal) => {
      setOperation("sync");
      setError("");
      const result = await submitHoldingsSync(allowReplacement, signal);
      if (signal?.aborted) {
        return;
      }
      if (result.kind === "synced") {
        setSnapshot(result.value);
      } else if (result.kind === "unauthorized") {
        setSnapshot((last) => last && { ...last, authorized: false });
        setError("同花顺授权已失效，请在运行 Milo 的电脑上重新连接。");
      } else if (result.kind === "recheck") {
        await read(signal, result.message);
        return;
      } else {
        setError(result.message);
      }
      setOperation(null);
    },
    [read]
  );

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function open() {
      const status = await read(signal);
      if (!status || signal.aborted) {
        return;
      }
      if (shouldImportOnOpen(initialMode, status.value, status.callback)) {
        await sync(false, signal);
      }
    }
    void open();
    return () => controller.abort();
  }, [read, sync, initialMode]);

  const readOnly = needsRead || !snapshot?.authorized;
  function refresh() {
    if (pending) {
      return;
    }
    if (readOnly) {
      return read(undefined, needsRead ? "已重新读取。" : "");
    }
    return sync();
  }
  function replaceCsv() {
    if (!(pending || readOnly) && snapshot?.source === "csv") {
      return sync(true);
    }
  }
  return {
    snapshot,
    pending,
    error,
    refresh,
    replaceCsv,
    needsRead,
    reading: operation === "read",
  };
}

export type LedgerConnection = ReturnType<typeof useLedger>;
