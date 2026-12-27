import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { parseTradeCsv, type ThsMonth, tradeCsvHeader } from "@milo/contracts";
import { eq, inArray } from "drizzle-orm";
import {
  createDatabase,
  createLedgerRepository,
  createThsHistoryRepository,
  ThsHistoryConflict,
  tradeRepository,
} from "./index.js";
import {
  ledgerImports,
  thsMonthHistory,
  thsMonths,
  tradeJournals,
} from "./schema.js";
import { migrateTestDatabase } from "./test-migrations.js";

const connectionString = process.env.MILO_TEST_DATABASE_URL;

function fixture(month: string, profit = "0"): ThsMonth {
  const fill = {
    symbol: "000001",
    name: null,
    date: `${month}-02`,
    operation: "买入",
    quantity: "100",
    price: "10.0123456789",
    amount: "-1001.23456789",
    fee: null,
    cost: null,
    note: null,
  };
  return {
    month,
    through: `${month}-20`,
    accounts: [
      {
        kind: "stock",
        name: "样例",
        externalId: "manual_id:1",
        currency: "CNY",
        sourceAsOf: null,
        transactions: [fill, fill],
        cleared: [],
        daily: [],
        cash: null,
        profit,
      },
      {
        kind: "fund",
        name: "样例",
        externalId: "fund:1",
        currency: null,
        sourceAsOf: null,
        transactions: [],
        cleared: null,
        daily: [],
        cash: null,
        profit: null,
      },
    ],
  };
}

test("THS month revisions on PostgreSQL", {
  skip: connectionString
    ? false
    : "Set MILO_TEST_DATABASE_URL to a test database.",
}, async (t) => {
  assert.ok(connectionString);
  const database = createDatabase({ connectionString });
  const { db } = database;
  const repo = createThsHistoryRepository(db);
  const owner = randomUUID();
  const other = randomUUID();
  const first = new Date("2026-03-21T00:00:00Z");
  const later = new Date("2026-03-22T00:00:00Z");
  const march = fixture("2026-03");
  const february = fixture("2026-02");
  const archives = () =>
    db.select().from(thsMonthHistory).where(eq(thsMonthHistory.ownerId, owner));
  t.after(async () => {
    try {
      await db
        .delete(thsMonths)
        .where(inArray(thsMonths.ownerId, [owner, other]));
      await db.delete(ledgerImports).where(eq(ledgerImports.ownerId, owner));
      await db.delete(tradeJournals).where(eq(tradeJournals.ownerId, owner));
    } finally {
      await database.close();
    }
  });
  await migrateTestDatabase(database);
  const ledger = createLedgerRepository(db);
  const journal = tradeRepository(db, owner);
  const holdings = await ledger.replaceAccounts(owner, [], first, {
    source: "csv",
    expectedImportedAt: null,
  });
  const csv = await journal.replace(
    null,
    parseTradeCsv(
      [
        tradeCsvHeader.join(","),
        "T1,2026-03-02,样例,000001,,CNY,买入,1,100,0,",
      ].join("\n")
    )
  );

  assert.equal(await repo.read(owner, march.month), null);
  assert.deepEqual(await repo.list(owner), []);
  const initial = await repo.save(owner, march, first, null);
  const another = await repo.save(other, march, first, null);
  const earlierMonth = await repo.save(owner, february, later, null);

  await t.test(
    "retains duplicate fills, retries and summary-only month ordering",
    async () => {
      assert.deepEqual(await repo.read(owner, march.month), {
        ...march,
        revision: initial.revision,
        importedAt: first.toISOString(),
      });
      const retry = { ...march, accounts: [...march.accounts].reverse() };
      assert.deepEqual(await repo.save(owner, retry, later, null), initial);
      assert.deepEqual(
        await repo.list(owner),
        [initial, earlierMonth].map(
          ({ month, through, importedAt, revision }) => ({
            month,
            through,
            importedAt,
            revision,
            accountCount: 2,
            transactionCount: 2,
          })
        )
      );
      assert.deepEqual(await archives(), []);
    }
  );

  await t.test(
    "rejects stale, shorter and invalid reads without creating a revision",
    async () => {
      const changed = fixture(march.month, "1");
      await assert.rejects(
        repo.save(owner, changed, later, null),
        ThsHistoryConflict
      );
      await assert.rejects(
        repo.save(owner, changed, first, initial.revision),
        ThsHistoryConflict
      );
      await assert.rejects(
        repo.save(
          owner,
          { ...changed, through: "2026-03-19" },
          later,
          initial.revision
        ),
        ThsHistoryConflict
      );
      await assert.rejects(
        repo.save(owner, { ...changed, accounts: [] }, later, initial.revision)
      );
      // PostgreSQL jsonb rejects a NUL after the previous row has been archived.
      const invalid = {
        ...changed,
        accounts: changed.accounts.map((a) => ({ ...a, name: "x\u0000" })),
      };
      await assert.rejects(repo.save(owner, invalid, later, initial.revision));
      assert.deepEqual(await repo.read(owner, march.month), initial);
      assert.deepEqual(await archives(), []);
    }
  );

  await t.test(
    "a concurrent replacement archives once and leaves unrelated sources alone",
    async () => {
      const updates = ["10", "11"].map((profit) => {
        const changed = fixture(march.month, profit);
        changed.accounts = changed.accounts
          .slice(0, 1)
          .map((a) => ({ ...a, transactions: [] }));
        return repo.save(owner, changed, later, initial.revision);
      });
      const results = await Promise.allSettled(updates);
      const success = results.find((result) => result.status === "fulfilled");
      assert.ok(success);
      assert.ok(
        results.some(
          (result) =>
            result.status === "rejected" &&
            result.reason instanceof ThsHistoryConflict
        )
      );
      assert.deepEqual(await repo.read(owner, march.month), success.value);
      assert.notEqual(success.value.revision, initial.revision);
      const [summary] = await repo.list(owner);
      assert.equal(summary?.accountCount, 1);
      assert.equal(summary.transactionCount, 0);
      assert.deepEqual(await archives(), [
        { ...initial, ownerId: owner, importedAt: first },
      ]);
      assert.deepEqual(await repo.read(other, march.month), another);
      assert.deepEqual(await repo.read(owner, february.month), earlierMonth);
      assert.deepEqual(await ledger.listAccounts(owner), holdings);
      assert.deepEqual(await journal.read(), csv);
    }
  );

  await t.test(
    "a range includes only this owner's current revisions across year boundaries and skips gaps",
    async () => {
      await repo.save(owner, fixture("2025-11"), first, null);
      const old = await repo.save(owner, fixture("2025-12"), first, null);
      const current = await repo.save(
        owner,
        fixture(old.month, "12"),
        later,
        old.revision
      );
      await repo.save(other, fixture("2026-01"), first, null);
      assert.deepEqual(await repo.readRange(owner, "2025-12", "2026-02"), [
        current,
        earlierMonth,
      ]);
      assert.deepEqual(await repo.readRange(owner, "2025-12", "2025-12"), [
        current,
      ]);
      assert.deepEqual(await repo.readRange(owner, "2026-01", "2026-01"), []);
      assert.deepEqual(await repo.readRange(other, "2026-02", "2026-03"), [
        another,
      ]);
    }
  );

  await t.test("rejects invalid month ranges and blank owners", async () => {
    await assert.rejects(repo.readRange(owner, "2026-3", "2026-04"));
    await assert.rejects(repo.readRange(owner, "2026-01", "2026-13"));
    await assert.rejects(
      repo.readRange(owner, "2026-03", "2026-02"),
      RangeError
    );
    await assert.rejects(repo.readRange(" ", "2026-02", "2026-03"));
  });
});
