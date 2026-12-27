import "server-only";
import {
  fetchLedgerHoldings,
  LedgerConnectionError,
} from "@milo/connectors/ledger";
import {
  confirmHoldingsCsvSchema,
  csvMaxBytes,
  LedgerCsvError,
  ledgerStatusSchema,
  parseHoldingsCsv,
} from "@milo/contracts";
import { createLedgerRepository, LedgerSnapshotConflictError } from "@milo/db";
import { ledgerImportMessage } from "@/lib/ledger-sync";
import { readBoundedJson } from "../agent-client/chat";
import { LedgerHttpError } from "../ledger-access";
import { getLedgerAccessToken, hasLedgerAuthorization } from "../ledger-oauth";
import { businessDatabase } from "./database";

// This deployment has one local owner. Request parameters cannot select an owner.
const owner = "local";
function repository() {
  return createLedgerRepository(businessDatabase());
}

export function loadHoldings() {
  return repository().listAccounts(owner);
}

function configuredToken() {
  return process.env.MILO_LEDGER_ACCESS_TOKEN?.trim();
}

function authorizationUnavailable() {
  return new LedgerHttpError(
    503,
    "ledger_auth_unavailable",
    "账本授权暂时不可用，请稍后重试。"
  );
}

export async function loadLedgerStatus() {
  const [snapshot, authorized] = await Promise.all([
    loadHoldings(),
    Boolean(configuredToken()) ||
      hasLedgerAuthorization().catch(() => {
        throw authorizationUnavailable();
      }),
  ]);
  return ledgerStatusSchema.parse({
    authorized,
    source: snapshot.source ?? null,
    importedAt: snapshot.importedAt,
    holdingCount: snapshot.accounts.reduce(
      (total, account) => total + account.holdings.length,
      0
    ),
  });
}

export async function importHoldings(source: "ths" | "unspecified" = "ths") {
  const snapshot = await loadHoldings();
  if (source === "unspecified" && snapshot.source === "csv") {
    throw new LedgerHttpError(
      409,
      "ledger_source_required",
      "请明确要使用同花顺替换当前快照。"
    );
  }
  const started = new Date();
  const accounts = await withLedgerAuthorization(fetchLedgerHoldings, "持仓");
  try {
    return await repository().replaceAccounts(owner, accounts, started, {
      source: "ths",
      expectedImportedAt: snapshot.importedAt,
    });
  } catch (error) {
    throw importError(error);
  }
}

export async function importHoldingsCsv(request: Request) {
  // JSON escaping may double the text length. The parser separately checks
  // the decoded UTF-8 byte count and rebuilds all rows from the original CSV.
  const body = await readBoundedJson(request, csvMaxBytes * 2 + 1024);
  const input = confirmHoldingsCsvSchema.safeParse(body);
  if (!input.success) {
    throw new LedgerHttpError(
      400,
      "invalid_holdings_csv",
      "请先预览并确认持仓 CSV。"
    );
  }
  const { csv, expectedImportedAt } = input.data;
  try {
    const accounts = parseHoldingsCsv(csv);
    return await repository().replaceAccounts(owner, accounts, new Date(), {
      source: "csv",
      expectedImportedAt,
    });
  } catch (error) {
    throw importError(error);
  }
}

function importError(error: unknown) {
  if (error instanceof LedgerCsvError) {
    return new LedgerHttpError(400, "invalid_holdings_csv", error.message);
  }
  if (error instanceof LedgerSnapshotConflictError) {
    return new LedgerHttpError(
      409,
      "ledger_changed",
      "当前持仓已更新，本次未保存。请核对快照时间后重新导入。"
    );
  }
  return error;
}

export async function withLedgerAuthorization<T>(
  read: (token: string) => Promise<T>,
  target: "持仓" | "月报"
) {
  const unauthorized = () =>
    new LedgerHttpError(
      401,
      "ledger_unauthorized",
      "请先在同花顺授权 Milo 只读访问账本。"
    );
  let token: string | null;
  try {
    token = configuredToken() || (await getLedgerAccessToken());
  } catch {
    // biome-ignore lint/style/useErrorCause: OAuth transport errors may carry credentials.
    throw authorizationUnavailable();
  }
  if (!token) {
    throw unauthorized();
  }
  return read(token).catch((error: unknown) => {
    if (error instanceof LedgerConnectionError && error.unauthorized) {
      throw unauthorized();
    }
    const reason =
      error instanceof LedgerConnectionError ? error.reason : "unavailable";
    throw new LedgerHttpError(
      502,
      "ledger_import_failed",
      ledgerImportMessage(target, reason),
      reason
    );
  });
}
