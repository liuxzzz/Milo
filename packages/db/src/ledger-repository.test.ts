import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { inArray } from "drizzle-orm";
import { createDatabase, createLedgerRepository } from "./index.js";
import { ledgerAccounts, ledgerImports } from "./schema.js";

import { migrateTestDatabase } from "./test-migrations.js";

const connectionString = process.env.MILO_TEST_DATABASE_URL;

test("account imports on PostgreSQL", {
  skip: connectionString
    ? false
    : "Set MILO_TEST_DATABASE_URL to a test database.",
}, async (t) => {
  assert.ok(connectionString);
  const database = createDatabase({ connectionString });
  const repo = createLedgerRepository(database.db);
  const owner = randomUUID();
  const otherOwner = randomUUID();
  const legacyOwner = randomUUID();
  const first = new Date("2020-01-01T00:00:00Z");
  const second = new Date("2020-01-02T00:00:00Z");
  const third = new Date("2020-01-03T00:00:00Z");
  const account = {
    externalId: "test-account",
    name: "Fixture",
    currency: "USD",
    sourceAsOf: "2019-12-31 15:00:00",
    holdings: [
      {
        symbol: "FIXTURE",
        name: null,
        currency: "USD",
        quantity: "1.000000000000000001",
        marketValue: null,
      },
    ],
  };
  t.after(async () => {
    try {
      await database.db
        .delete(ledgerImports)
        .where(
          inArray(ledgerImports.ownerId, [owner, otherOwner, legacyOwner])
        );
    } finally {
      await database.close();
    }
  });
  await migrateTestDatabase(database);

  await t.test(
    "a successful empty import is distinct from the first visit",
    async () => {
      assert.deepEqual(await repo.listAccounts(owner), {
        accounts: [],
        importedAt: null,
      });
      const empty = { accounts: [], importedAt: first.toISOString() };
      assert.deepEqual(await repo.replaceAccounts(owner, [], first), empty);
      assert.deepEqual(await repo.listAccounts(owner), empty);
    }
  );

  await t.test("imports are owner scoped, atomic and retryable", async () => {
    await repo.replaceAccounts(otherOwner, [account], first);
    const secondAccount = {
      externalId: "secondary",
      name: "Another fixture",
      sourceAsOf: null,
      holdings: [],
    };
    const expected = {
      accounts: [
        { ...secondAccount, currency: null, holdingsImported: true },
        { ...account, holdingsImported: true },
      ],
      importedAt: second.toISOString(),
    };
    assert.deepEqual(
      await repo.replaceAccounts(owner, [account, secondAccount], second),
      expected
    );
    assert.deepEqual(
      await repo.replaceAccounts(owner, [account, secondAccount], second),
      expected
    );
    await assert.rejects(
      repo.replaceAccounts(owner, [account, account], third)
    );
    // PostgreSQL refuses a NUL in a text column after the transaction started.
    await assert.rejects(
      repo.replaceAccounts(
        owner,
        [{ ...account, name: "invalid\u0000text" }],
        third
      )
    );
    assert.deepEqual(await repo.listAccounts(owner), expected);
    await repo.replaceAccounts(owner, [], third);
    assert.deepEqual(await repo.listAccounts(otherOwner), {
      accounts: [{ ...account, holdingsImported: true }],
      importedAt: first.toISOString(),
    });
  });

  await t.test(
    "concurrent imports and late replays retain the newest complete account list",
    async () => {
      const earlier = new Date("2020-01-04T00:00:00Z");
      const later = new Date("2020-01-05T00:00:00Z");
      const latest = {
        ...account,
        name: "Renamed fixture",
        holdings: [],
        sourceAsOf: "2020-01-05",
      };
      await Promise.all([
        repo.replaceAccounts(owner, [latest], later),
        repo.replaceAccounts(owner, [account], earlier),
      ]);
      const expected = {
        accounts: [{ ...latest, holdingsImported: true }],
        importedAt: later.toISOString(),
      };
      assert.deepEqual(
        await repo.replaceAccounts(owner, [], earlier),
        expected
      );
      assert.deepEqual(
        await repo.replaceAccounts(owner, [account], later),
        expected
      );
      assert.deepEqual(await repo.listAccounts(owner), expected);
    }
  );

  await t.test(
    "a directory-only legacy row gains verified holdings only after a fresh import",
    async () => {
      await database.db
        .insert(ledgerImports)
        .values({ ownerId: legacyOwner, importedAt: first });
      await database.db.insert(ledgerAccounts).values({
        ownerId: legacyOwner,
        externalId: account.externalId,
        name: account.name,
        currency: account.currency,
      });
      const directoryOnly = {
        ...account,
        holdings: [],
        sourceAsOf: null,
        holdingsImported: false,
      };
      assert.deepEqual(await repo.listAccounts(legacyOwner), {
        accounts: [directoryOnly],
        importedAt: first.toISOString(),
      });
      assert.deepEqual(
        await repo.replaceAccounts(legacyOwner, [account], second),
        {
          accounts: [{ ...account, holdingsImported: true }],
          importedAt: second.toISOString(),
        }
      );
      const emptied = { ...account, sourceAsOf: null, holdings: [] };
      assert.deepEqual(
        await repo.replaceAccounts(legacyOwner, [emptied], third),
        {
          accounts: [{ ...emptied, holdingsImported: true }],
          importedAt: third.toISOString(),
        }
      );
    }
  );
});
