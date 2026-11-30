import "server-only";
import { createDatabase } from "@milo/db";
import { LedgerHttpError } from "../ledger-access";

const localProcess = globalThis as typeof globalThis & {
  miloLedgerDb?: ReturnType<typeof createDatabase>;
};

export function businessDatabase() {
  if (!localProcess.miloLedgerDb) {
    const url = process.env.DATABASE_URL;
    if (!(url || process.env.PGHOST)) {
      throw new LedgerHttpError(
        503,
        "storage_unavailable",
        "请先配置本机 PostgreSQL 并运行数据迁移。"
      );
    }
    localProcess.miloLedgerDb = createDatabase({
      ...(url ? { connectionString: url } : { fromPgEnvironment: true }),
      onPoolError: () => process.emitWarning("Milo database connection failed"),
    });
  }
  return localProcess.miloLedgerDb.db;
}
