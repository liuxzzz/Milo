import {
  type LedgerStatus,
  ledgerAccountListSchema,
  ledgerStatusSchema,
} from "@milo/contracts";
import { useCallback, useEffect, useState } from "react";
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
  const [pending, setPending] = useState(true);
  const [error, setError] = useState("");

  const sync = useCallback(async (allowReplacement = false) => {
    setPending(true);
    setError("");
    try {
      const path = allowReplacement
        ? "/api/ledger/import"
        : "/api/ledger/import?auto=1";
      const response = await fetch(path, { method: "POST", cache: "no-store" });
      if (response.status === 401) {
        setSnapshot((last) => last && { ...last, authorized: false });
        setError("同花顺授权已失效，请重新连接。");
        return;
      }
      if (response.status === 409) {
        setError("本机持仓已变更，请刷新页面后重试。");
        return;
      }
      if (!response.ok) {
        setError("暂时无法获取完整持仓，请稍后重试。");
        return;
      }
      const data = ledgerAccountListSchema.parse(await response.json());
      if (data.source !== "ths" || !data.importedAt) {
        throw new Error("Missing import timestamp");
      }
      setSnapshot({
        authorized: true,
        source: "ths",
        importedAt: data.importedAt,
        holdingCount: data.accounts.reduce(
          (count, account) => count + account.holdings.length,
          0
        ),
      });
    } catch {
      setError("未能确认同步结果，请刷新页面后重试。");
    } finally {
      setPending(false);
    }
  }, []);

  const load = useCallback(
    async (opening?: { mode: string | null; signal: AbortSignal }) => {
      const signal = opening?.signal;
      setPending(true);
      setError("");
      try {
        const response = await fetch("/api/ledger/status", {
          cache: "no-store",
          signal: signal ?? null,
        });
        if (!response.ok) {
          throw new Error("Ledger unavailable");
        }
        const value = ledgerStatusSchema.parse(await response.json());
        if (signal?.aborted) {
          return;
        }
        // Only the active effect consumes the callback and starts an import.
        const callback = consumeCallback();
        setSnapshot(value);
        if (callback === "error") {
          setError("未能完成同花顺授权，请重新连接。");
        } else if (
          opening &&
          shouldImportOnOpen(opening.mode, value, callback)
        ) {
          await sync();
        }
      } catch {
        if (!signal?.aborted) {
          setError("未能读取本机持仓，请检查服务后重试。");
        }
      } finally {
        if (!signal?.aborted) {
          setPending(false);
        }
      }
    },
    [sync]
  );

  useEffect(() => {
    const controller = new AbortController();
    load({ mode: initialMode, signal: controller.signal });
    return () => controller.abort();
  }, [load, initialMode]);

  function refresh() {
    if (pending) {
      return;
    }
    // Status retries and ordinary sync buttons never authorize replacement.
    return snapshot ? sync() : load();
  }
  function replaceCsv() {
    if (!pending && snapshot?.source === "csv" && snapshot.authorized) {
      return sync(true);
    }
  }
  return { snapshot, pending, error, refresh, replaceCsv };
}

export type LedgerConnection = ReturnType<typeof useLedger>;
