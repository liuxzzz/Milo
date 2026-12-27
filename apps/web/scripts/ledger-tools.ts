import "server-only";
import {
  LedgerConnectionError,
  listLedgerTools,
} from "@milo/connectors/ledger";
import { getLedgerAccessToken } from "../src/server/ledger-oauth.js";

const reconnect = {
  ok: false,
  message: "请先在 Milo 首页连接同花顺，授权失效时请重新连接。",
};

export async function inspectLedgerTools(
  configured: string | undefined,
  authorize = getLedgerAccessToken,
  list = listLedgerTools
) {
  try {
    const token = configured?.trim() || (await authorize());
    if (!token) {
      return reconnect;
    }
    const tools = await list(token);
    // Never print provider descriptions, defaults, examples or other fields.
    const message = JSON.stringify(
      tools,
      ["name", "parameters", "type", "required"],
      2
    );
    if (!message.includes(token)) {
      return { ok: true, message };
    }
  } catch (error) {
    if (error instanceof LedgerConnectionError && error.unauthorized) {
      return reconnect;
    }
  }
  return { ok: false, message: "暂时无法读取同花顺工具列表，请稍后重试。" };
}

if (import.meta.main) {
  const result = await inspectLedgerTools(process.env.MILO_LEDGER_ACCESS_TOKEN);
  const output = result.ok ? process.stdout : process.stderr;
  output.write(`${result.message}\n`);
  if (!result.ok) {
    process.exitCode = 1;
  }
}
