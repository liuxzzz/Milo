import type { LedgerHolding } from "@milo/contracts";
import { and, eq, lt, sql } from "drizzle-orm";
import type { createDatabase } from "./index.js";
import { ledgerAccounts, ledgerImports } from "./schema.js";

type Database = ReturnType<typeof createDatabase>["db"];

export interface ImportedLedgerAccount {
  currency?: string | null;
  externalId: string;
  holdings: LedgerHolding[];
  name: string;
  sourceAsOf: string | null;
}

function requireOwner(ownerId: string) {
  if (!ownerId.trim()) {
    throw new Error("A ledger owner is required.");
  }
}

async function readAccounts(
  database: Pick<Database, "select">,
  ownerId: string
) {
  // One statement gives the timestamp and all accounts the same MVCC snapshot.
  const rows = await database
    .select({
      importedAt: ledgerImports.importedAt,
      account: {
        externalId: ledgerAccounts.externalId,
        name: ledgerAccounts.name,
        currency: ledgerAccounts.currency,
        holdings: ledgerAccounts.holdings,
        sourceAsOf: ledgerAccounts.sourceAsOf,
      },
    })
    .from(ledgerImports)
    .leftJoin(ledgerAccounts, eq(ledgerImports.ownerId, ledgerAccounts.ownerId))
    .where(eq(ledgerImports.ownerId, ownerId))
    .orderBy(ledgerAccounts.externalId);
  return {
    accounts: rows.flatMap(({ account }) =>
      account
        ? [
            {
              ...account,
              holdingsImported: account.holdings !== null,
              holdings: account.holdings ?? [],
            },
          ]
        : []
    ),
    importedAt: rows[0]?.importedAt.toISOString() ?? null,
  };
}

export function createLedgerRepository(database: Database) {
  return {
    listAccounts(ownerId: string) {
      requireOwner(ownerId);
      return readAccounts(database, ownerId);
    },
    async replaceAccounts(
      ownerId: string,
      accounts: readonly ImportedLedgerAccount[],
      importedAt: Date
    ) {
      requireOwner(ownerId);
      if (!Number.isFinite(importedAt.getTime())) {
        throw new Error("A valid ledger import timestamp is required.");
      }
      const ids = new Set<string>();
      const records = accounts.map(
        ({ externalId, name, currency, holdings, sourceAsOf }) => {
          if (!(externalId.trim() && name.trim()) || ids.has(externalId)) {
            throw new Error(
              "Ledger accounts require unique IDs and nonempty names."
            );
          }
          if (!Array.isArray(holdings)) {
            throw new Error(
              "A complete holdings list is required for every imported account."
            );
          }
          ids.add(externalId);
          return {
            ownerId,
            externalId,
            name,
            currency: currency ?? null,
            holdings,
            sourceAsOf,
          };
        }
      );

      return await database.transaction(async (tx) => {
        // The conflict takes a per-owner row lock, including on the first import.
        // An older in-flight read cannot publish over a newer committed import.
        const accepted = await tx
          .insert(ledgerImports)
          .values({ ownerId, importedAt })
          .onConflictDoUpdate({
            target: ledgerImports.ownerId,
            set: { importedAt },
            setWhere: lt(ledgerImports.importedAt, importedAt),
          })
          .returning({ ownerId: ledgerImports.ownerId });

        if (accepted.length > 0) {
          // Bound the number of SQL parameters per INSERT for large imports.
          const batchSize = 1000;
          for (let start = 0; start < records.length; start += batchSize) {
            // biome-ignore lint/performance/noAwaitInLoops: A transaction uses one connection; finish each batch before submitting the next.
            await tx
              .insert(ledgerAccounts)
              .values(records.slice(start, start + batchSize))
              .onConflictDoUpdate({
                target: [ledgerAccounts.ownerId, ledgerAccounts.externalId],
                set: {
                  name: sql`excluded.name`,
                  currency: sql`excluded.currency`,
                  holdings: sql`excluded.holdings`,
                  sourceAsOf: sql`excluded.source_as_of`,
                },
              });
          }
          // One array parameter also handles a successfully imported empty ledger.
          await tx
            .delete(ledgerAccounts)
            .where(
              and(
                eq(ledgerAccounts.ownerId, ownerId),
                sql`${ledgerAccounts.externalId} <> ALL(${sql.param([...ids])}::text[])`
              )
            );
        }
        return readAccounts(tx, ownerId);
      });
    },
  };
}
