// Integration tests can run in parallel against one otherwise empty test DB.
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { createDatabase } from "./index.js";

export async function migrateTestDatabase(
  database: ReturnType<typeof createDatabase>
) {
  const lock = await database.pool.connect();
  try {
    await lock.query("select pg_advisory_lock(41321, 1)");
    await migrate(database.db, {
      migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)),
      migrationsSchema: "milo_migrations",
    });
  } finally {
    // Closing this dedicated session also releases the migration lock on errors.
    lock.release(true);
  }
}
