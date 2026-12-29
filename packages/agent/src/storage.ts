import { PostgresStore } from "@mastra/pg";
import { Pool } from "pg";

export function createRuntimeStorage(databaseUrl: string, schemaName: string) {
  const pool = new Pool({
    application_name: "milo-agent-service",
    connectionString: databaseUrl,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30_000,
    max: 5,
    query_timeout: 10_000,
  });

  const storage = new PostgresStore({
    id: "milo-mastra-storage",
    pool,
    schemaName,
  });

  return {
    storage,
    onPoolError: (report: () => void) => pool.on("error", report),
    probe: () => pool.query("SELECT 1"),
    async close() {
      try {
        await storage.close();
      } finally {
        // PostgresStore never closes an externally supplied pool.
        await pool.end();
      }
    },
  };
}
