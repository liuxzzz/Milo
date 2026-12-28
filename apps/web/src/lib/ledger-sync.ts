import {
  type LedgerImportReason,
  ledgerSyncFailureSchema,
} from "@milo/contracts";

type Target = "持仓" | "月报";
const guidance: Record<LedgerImportReason, string> = {
  position_mismatch:
    "同花顺返回的零持仓与其他数量、市值或成本记录有冲突。请核对账本后再同步。",
  account_mismatch:
    "同花顺返回的账户与请求不符。请核对同花顺里的账户后再同步。",
  period_mismatch: "同花顺返回的日期与查询范围不符。请核对复盘月份和账本日期。",
  currency_mismatch: "同花顺返回的币种信息有冲突。请在账本中核对币种。",
  incomplete: "同花顺返回的记录不完整。请等账本更新完成后再同步。",
  pagination:
    "无法确认已读完同花顺的所有分页。请稍后重试，若反复出现请检查 Milo 版本。",
  invalid_data: "无法识别同花顺返回的数据格式。请检查 Milo 是否有更新。",
  rate_limited: "同花顺限制了请求频率。请稍后再同步。",
  timeout: "读取同花顺账本超时。请检查主机网络后重试。",
  unavailable: "暂时无法读取同花顺账本。请稍后重试。",
};

export function ledgerImportMessage(
  target: Target,
  reason: LedgerImportReason
) {
  const hint =
    target === "持仓" && reason === "period_mismatch"
      ? "同花顺的账户和持仓记录日期不同，或一份在收盘前更新，另一份在收盘后更新。请等账本更新完成后再同步。"
      : guidance[reason];
  return `本次未更新${target}。${hint}`;
}

// A gateway error alone cannot tell us whether the server finished the write.
// Never display arbitrary upstream messages or infer that an old copy exists.
export async function readSyncRejection(response: Response, target: Target) {
  if (response.status === 403) {
    return "当前设备无法同步，请在运行 Milo 的电脑上操作。";
  }
  if (response.status === 400 && target === "月报") {
    return "请核对复盘月份，只能同步当前或过去的月份。";
  }
  if (response.status !== 502 && response.status !== 503) {
    return;
  }
  const parsed = ledgerSyncFailureSchema.safeParse(
    await response.json().catch(() => null)
  );
  if (!parsed.success) {
    return;
  }
  const { error } = parsed.data;
  if (response.status === 503 && error.code === "ledger_auth_unavailable") {
    return "暂时无法读取账本授权，请稍后重试。";
  }
  if (response.status === 502 && error.code === "ledger_import_failed") {
    return ledgerImportMessage(target, error.reason);
  }
}

type SyncResult<T> =
  | { kind: "synced"; value: T }
  | { kind: "unauthorized" }
  | { kind: "rejected" | "recheck"; message: string };

export async function submitLedgerSync<T>(
  target: Target,
  send: () => Promise<Response>,
  parse: (value: unknown) => T,
  signal?: AbortSignal
): Promise<SyncResult<T>> {
  try {
    signal?.throwIfAborted();
    const response = await send();
    signal?.throwIfAborted();
    if (response.ok) {
      return { kind: "synced", value: parse(await response.json()) };
    }
    if (response.status === 401) {
      return { kind: "unauthorized" };
    }
    if (response.status === 409) {
      return { kind: "recheck", message: `本机${target}已变更，本次未保存。` };
    }
    const message = await readSyncRejection(response, target);
    if (message) {
      return { kind: "rejected", message };
    }
  } catch {
    // Disposed callers ignore the result. For a live one the write may have committed.
  }
  return { kind: "recheck", message: `未能确认${target}同步结果。` };
}

export function localCopyTime(importedAt: string) {
  return new Date(importedAt).toLocaleString("zh-CN", {
    dateStyle: "medium",
    timeStyle: "medium",
  });
}
