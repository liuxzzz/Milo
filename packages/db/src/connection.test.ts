import assert from "node:assert/strict";
import test from "node:test";
import { createDatabase } from "./index.js";

test("explicit connection strings still reject blank values", () => {
  assert.throws(() => createDatabase({ connectionString: "   " }), {
    message: "A database connection string is required.",
  });
});

test("native PostgreSQL configuration does not set a connection URL", async () => {
  const database = createDatabase({ fromPgEnvironment: true });
  try {
    assert.equal(
      Object.hasOwn(database.pool.options, "connectionString"),
      false
    );
  } finally {
    await database.close();
  }
});

test("business storage rejects external hosts resolved by the driver", () => {
  for (const connectionString of [
    "postgresql://remote.example/milo",
    "postgresql://127.0.0.1/milo?host=remote.example",
  ]) {
    assert.throws(() => createDatabase({ connectionString }), {
      message: "Milo requires a local PostgreSQL connection.",
    });
  }
});
