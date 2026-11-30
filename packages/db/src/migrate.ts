import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDatabase } from "./index.js";

const database = createDatabase(
  process.env.DATABASE_URL
    ? { connectionString: process.env.DATABASE_URL }
    : { fromPgEnvironment: true }
);
try {
  const lock = await database.pool.connect();
  try {
    await lock.query("SELECT pg_advisory_lock(41321, 1)");
    await migrate(database.db, {
      migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)),
      migrationsSchema: "milo_migrations",
    });
    process.stdout.write("Milo business schema is ready.\n");
  } finally {
    lock.release(true);
  }
} catch {
  process.stderr.write(
    "Milo migration failed. Check the local database connection, schema ownership and migration history.\n"
  );
  process.exitCode = 1;
} finally {
  await database.close();
}
