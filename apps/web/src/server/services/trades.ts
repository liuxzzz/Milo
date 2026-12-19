import "server-only";
import {
  clearTradesSchema,
  csvMaxBytes,
  parseTradeCsv,
  replaceTradesSchema,
} from "@milo/contracts";
import { tradeRepository } from "@milo/db";
import { replayTrades } from "@milo/domain";
import { readBoundedJson } from "../agent-client/chat";
import { LedgerHttpError } from "../ledger-access";
import { businessDatabase } from "./database";

function invalidInput() {
  return new LedgerHttpError(
    400,
    "invalid_trades",
    "请检查流水文件和确认状态。"
  );
}

export async function processTradeJournal(request: Request) {
  const repo = tradeRepository(businessDatabase(), "local");
  if (request.method === "GET") {
    return repo.read();
  }
  if (request.method === "DELETE") {
    const parsed = clearTradesSchema.safeParse(await readBoundedJson(request));
    if (!parsed.success) {
      throw invalidInput();
    }
    return repo.clear(parsed.data.expectedRevision);
  }
  const parsed = replaceTradesSchema.safeParse(
    await readBoundedJson(request, csvMaxBytes * 2 + 1024)
  );
  if (!parsed.success) {
    throw invalidInput();
  }
  const { csv, expectedRevision, confirm } = parsed.data;
  const entries = parseTradeCsv(csv);
  replayTrades(entries);
  if (!confirm) {
    return { entries, importedAt: null, revision: expectedRevision };
  }
  return repo.replace(expectedRevision, entries);
}
