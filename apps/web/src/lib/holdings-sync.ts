import {
  type LedgerStatus,
  ledgerAccountListSchema,
  ledgerStatusSchema,
} from "@milo/contracts";
import { localCopyTime, submitLedgerSync } from "./ledger-sync";

export async function readHoldingsStatus(signal?: AbortSignal) {
  const response = await fetch("/api/ledger/status", {
    cache: "no-store",
    signal: signal ?? null,
  });
  if (!response.ok) {
    throw new Error("Ledger unavailable");
  }
  return ledgerStatusSchema.parse(await response.json());
}

function importedStatus(value: unknown): LedgerStatus {
  const data = ledgerAccountListSchema.parse(value);
  if (data.source !== "ths" || !data.importedAt) {
    throw new Error("Expected a dated holdings snapshot");
  }
  return {
    authorized: true,
    source: "ths",
    importedAt: data.importedAt,
    holdingCount: data.accounts.reduce(
      (count, account) => count + account.holdings.length,
      0
    ),
  };
}

export function localHoldingsNotice(status: LedgerStatus) {
  if (!status.importedAt) {
    return "本机尚无持仓快照。";
  }
  const source = status.source === "csv" ? "CSV" : "同花顺";
  return `本机${source}快照保存于 ${localCopyTime(status.importedAt)}，共 ${status.holdingCount} 项持仓。`;
}

export function submitHoldingsSync(
  allowReplacement: boolean,
  signal?: AbortSignal
) {
  // Only an explicit confirmation may replace a local CSV.
  const path = allowReplacement
    ? "/api/ledger/import"
    : "/api/ledger/import?auto=1";
  return submitLedgerSync(
    "持仓",
    () =>
      fetch(path, {
        method: "POST",
        cache: "no-store",
        signal: signal ?? null,
      }),
    importedStatus,
    signal
  );
}
