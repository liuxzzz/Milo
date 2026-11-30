import "server-only";
import {
  fetchLedgerHoldings,
  LedgerConnectionError,
} from "@milo/connectors/ledger";
import { createLedgerRepository } from "@milo/db";
import { LedgerHttpError } from "../ledger-access";
import { getLedgerAccessToken } from "../ledger-oauth";
import { businessDatabase } from "./database";

// This deployment has one local owner. Request parameters cannot select an owner.
const owner = "local";
function repository() {
  return createLedgerRepository(businessDatabase());
}

export function loadHoldings() {
  return repository().listAccounts(owner);
}

export async function importHoldings() {
  const started = new Date();
  const unauthorized = () =>
    new LedgerHttpError(
      401,
      "ledger_unauthorized",
      "请先通过同花顺授权 Milo 读取当前持仓。"
    );
  let token: string | null;
  try {
    token =
      process.env.MILO_LEDGER_ACCESS_TOKEN || (await getLedgerAccessToken());
  } catch {
    // biome-ignore lint/style/useErrorCause: OAuth transport errors may carry credentials.
    throw new LedgerHttpError(
      503,
      "ledger_auth_unavailable",
      "账本授权暂时不可用，请稍后重试。"
    );
  }
  if (!token) {
    throw unauthorized();
  }
  const accounts = await fetchLedgerHoldings(token).catch((error: unknown) => {
    if (error instanceof LedgerConnectionError && error.unauthorized) {
      throw unauthorized();
    }
    throw new LedgerHttpError(
      502,
      "ledger_import_failed",
      "未能读取完整持仓。已保留上次结果，请稍后重试。"
    );
  });
  return repository().replaceAccounts(owner, accounts, started);
}
