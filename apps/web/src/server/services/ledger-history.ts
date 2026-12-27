import "server-only";
import { fetchThsMonth, monthEnd } from "@milo/connectors/ledger";
import { syncThsMonthSchema, thsMonthSummarySchema } from "@milo/contracts";
import { createThsHistoryRepository, ThsHistoryConflict } from "@milo/db";
import { readBoundedJson } from "../agent-client/chat";
import { LedgerHttpError } from "../ledger-access";
import { businessDatabase } from "./database";
import { withLedgerAuthorization } from "./ledger";

const owner = "local";
export function listHistory() {
  return createThsHistoryRepository(businessDatabase()).list(owner);
}

export async function syncHistory(request: Request) {
  const started = new Date();
  const parsed = syncThsMonthSchema.safeParse(
    await readBoundedJson(request, 512)
  );
  if (!(parsed.success && monthEnd(parsed.data.month, started))) {
    throw new LedgerHttpError(
      400,
      "invalid_history_month",
      "请选择当前或过去的月份。"
    );
  }
  const { month, expectedRevision } = parsed.data;
  const repo = createThsHistoryRepository(businessDatabase());
  const data = await withLedgerAuthorization(
    (token) => fetchThsMonth(token, month, started),
    "未能读取完整的月度记录。已保留上次同步结果。"
  );
  request.signal.throwIfAborted();
  try {
    const saved = await repo.save(owner, data, started, expectedRevision);
    return thsMonthSummarySchema.parse({
      month,
      through: saved.through,
      importedAt: saved.importedAt,
      revision: saved.revision,
      accountCount: saved.accounts.length,
      transactionCount: saved.accounts.reduce(
        (n, item) => n + item.transactions.length,
        0
      ),
    });
  } catch (error) {
    if (error instanceof ThsHistoryConflict) {
      // biome-ignore lint/style/useErrorCause: Keep internal storage errors out of public responses.
      throw new LedgerHttpError(
        409,
        "history_changed",
        "本月记录已更新，请刷新后重试。"
      );
    }
    throw error;
  }
}
