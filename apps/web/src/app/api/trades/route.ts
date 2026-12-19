import { LedgerCsvError } from "@milo/contracts";
import { TradeJournalConflict } from "@milo/db";
import {
  assertOwnerRequest,
  LedgerHttpError,
  ledgerJson,
} from "@/server/ledger-access";
import { processTradeJournal } from "@/server/services/trades";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handle(request: Request) {
  try {
    assertOwnerRequest(request, request.method !== "GET");
    return ledgerJson(await processTradeJournal(request));
  } catch (error) {
    if (error instanceof LedgerHttpError) {
      return ledgerJson({ error: error.message }, error.status);
    }
    if (error instanceof LedgerCsvError) {
      return ledgerJson({ error: error.message }, 400);
    }
    if (error instanceof TradeJournalConflict) {
      return ledgerJson(
        { error: "其他页面已修改交易流水，请重新预览或重新打开后核对。" },
        409
      );
    }
    return ledgerJson(
      { error: "暂时无法读取或保存本机交易流水，请检查数据库迁移。" },
      503
    );
  }
}

export { handle as GET, handle as POST, handle as DELETE };
