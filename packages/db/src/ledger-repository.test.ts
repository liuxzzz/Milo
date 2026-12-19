import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { holdingsCsvHeader, parseHoldingsCsv } from "@milo/contracts";
import { inArray } from "drizzle-orm";
import {
  createDatabase,
  createLedgerRepository,
  LedgerSnapshotConflictError,
} from "./index.js";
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
  const csvOwner = randomUUID();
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
          inArray(ledgerImports.ownerId, [
            owner,
            otherOwner,
            legacyOwner,
            csvOwner,
          ])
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
      const empty = {
        source: "ths",
        accounts: [],
        importedAt: first.toISOString(),
      };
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
      source: "ths",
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
    const history = await repo.recentSnapshots(owner, 3);
    assert.deepEqual(history, [
      expected,
      { source: "ths", importedAt: first.toISOString(), accounts: [] },
    ]);
    await repo.replaceAccounts(owner, [], third);
    assert.deepEqual(await repo.listAccounts(otherOwner), {
      accounts: [{ ...account, holdingsImported: true }],
      source: "ths",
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
        source: "ths",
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
    "CSV confirms a specific version, deduplicates retries and archives only accepted snapshots",
    async () => {
      const csv = parseHoldingsCsv(
        [
          holdingsCsvHeader.join(","),
          "组合,000001.SZ,平安银行,2,98,CNY,80,2020-01-01",
          "组合,TSM,,1,20,USD,,2020-01-01",
        ].join("\n")
      );
      const options = { source: "csv", expectedImportedAt: null } as const;
      assert.deepEqual(await repo.recentSnapshots(csvOwner, 2), []);
      const initial = await repo.replaceAccounts(csvOwner, csv, first, options);
      assert.deepEqual(initial, {
        accounts: csv,
        source: "csv",
        importedAt: first.toISOString(),
      });
      const reordered = csv.map((row) => ({
        ...row,
        holdings: [...row.holdings].reverse(),
      }));
      assert.deepEqual(
        await repo.replaceAccounts(csvOwner, reordered, second, options),
        initial
      );
      assert.deepEqual(await repo.recentSnapshots(csvOwner, 2), [initial]);
      const changed = csv.map((row) => ({ ...row, sourceAsOf: "2020-01-02" }));
      await assert.rejects(
        repo.replaceAccounts(csvOwner, changed, second, options),
        LedgerSnapshotConflictError
      );
      const update = { ...options, expectedImportedAt: initial.importedAt };
      const results = await Promise.allSettled([
        repo.replaceAccounts(csvOwner, changed, second, update),
        repo.replaceAccounts(
          csvOwner,
          changed.map((row) => ({ ...row, name: "另一份" })),
          third,
          update
        ),
      ]);
      assert.equal(
        results.filter(({ status }) => status === "fulfilled").length,
        1
      );
      assert.ok(
        results.some(
          (row) =>
            row.status === "rejected" &&
            row.reason instanceof LedgerSnapshotConflictError
        )
      );
      const current = await repo.listAccounts(csvOwner);
      assert.deepEqual(await repo.recentSnapshots(csvOwner, 2), [
        current,
        initial,
      ]);
      await assert.rejects(
        repo.replaceAccounts(csvOwner, csv, new Date("2020-01-04"), update),
        LedgerSnapshotConflictError
      );
      // An authorized THS read may complete after a CSV import. It must not
      // replace the intervening local file even with a later wall-clock time.
      await assert.rejects(
        repo.replaceAccounts(csvOwner, [account], new Date("2020-01-05"), {
          source: "ths",
          expectedImportedAt: initial.importedAt,
        }),
        LedgerSnapshotConflictError
      );
      assert.deepEqual(await repo.listAccounts(csvOwner), current);
      const newest = await repo.replaceAccounts(
        csvOwner,
        [account],
        new Date("2020-01-05"),
        { source: "ths", expectedImportedAt: current.importedAt }
      );
      assert.equal(newest.source, "ths");
      assert.deepEqual(await repo.recentSnapshots(csvOwner, 1), [newest]);
      assert.deepEqual(await repo.recentSnapshots(csvOwner, 5), [
        newest,
        current,
        initial,
      ]);
      assert.throws(() => repo.recentSnapshots(csvOwner, 0), RangeError);
      assert.throws(() => repo.recentSnapshots(csvOwner, 101), RangeError);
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
        source: "ths",
        importedAt: first.toISOString(),
      });
      assert.deepEqual(
        await repo.replaceAccounts(legacyOwner, [account], second),
        {
          accounts: [{ ...account, holdingsImported: true }],
          source: "ths",
          importedAt: second.toISOString(),
        }
      );
      assert.deepEqual((await repo.recentSnapshots(legacyOwner, 2))[1], {
        accounts: [directoryOnly],
        source: "ths",
        importedAt: first.toISOString(),
      });
      const emptied = { ...account, sourceAsOf: null, holdings: [] };
      assert.deepEqual(
        await repo.replaceAccounts(legacyOwner, [emptied], third),
        {
          accounts: [{ ...emptied, holdingsImported: true }],
          source: "ths",
          importedAt: third.toISOString(),
        }
      );
    }
  );
});
