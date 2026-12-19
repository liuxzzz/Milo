import { isDeepStrictEqual } from "node:util";
import type { LedgerAccountList, LedgerHolding } from "@milo/contracts";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import type { createDatabase } from "./index.js";
import { ledgerAccounts, ledgerHistory, ledgerImports } from "./schema.js";

type Database = ReturnType<typeof createDatabase>["db"];

export interface ImportedLedgerAccount {
  currency?: string | null;
  externalId: string;
  holdings: LedgerHolding[];
  name: string;
  sourceAsOf: string | null;
}

export class LedgerSnapshotConflictError extends Error {}

interface ConfirmedSnapshot {
  expectedImportedAt: string | null;
  source: "csv" | "ths";
}

function orderedAccounts(accounts: readonly ImportedLedgerAccount[]) {
  return accounts
    .map(({ holdings, externalId, name, currency, sourceAsOf }) => ({
      externalId,
      name,
      currency: currency ?? null,
      sourceAsOf,
      holdings: [...holdings].sort(
        (a, b) =>
          a.currency?.localeCompare(b.currency ?? "") ||
          a.symbol.localeCompare(b.symbol)
      ),
    }))
    .sort((a, b) => a.externalId.localeCompare(b.externalId));
}

// A retry after losing the HTTP response may carry an old version. Returning
// the current snapshot for the same data is safe even in that case.
function shouldPublishSnapshot(
  previous: LedgerAccountList,
  accounts: readonly ImportedLedgerAccount[],
  importedAt: Date,
  confirmation: ConfirmedSnapshot
) {
  if (
    confirmation.source === "csv" &&
    previous.source === "csv" &&
    isDeepStrictEqual(
      orderedAccounts(previous.accounts),
      orderedAccounts(accounts)
    )
  ) {
    return false;
  }
  if (
    previous.importedAt !== confirmation.expectedImportedAt ||
    (previous.importedAt &&
      importedAt.getTime() <= Date.parse(previous.importedAt))
  ) {
    throw new LedgerSnapshotConflictError();
  }
  return true;
}

function requireOwner(ownerId: string) {
  if (!ownerId.trim()) {
    throw new Error("A ledger owner is required.");
  }
}

async function readAccounts(
  database: Pick<Database, "select">,
  ownerId: string
): Promise<LedgerAccountList> {
  // One statement gives the timestamp and all accounts the same MVCC snapshot.
  const rows = await database
    .select({
      importedAt: ledgerImports.importedAt,
      source: ledgerImports.source,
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
    ...(rows[0] ? { source: rows[0].source } : {}),
  };
}

export function createLedgerRepository(database: Database) {
  return {
    listAccounts(ownerId: string) {
      requireOwner(ownerId);
      return readAccounts(database, ownerId);
    },
    recentSnapshots(
      ownerId: string,
      limit: number
    ): Promise<LedgerAccountList[]> {
      requireOwner(ownerId);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new RangeError("Snapshot limit must be between 1 and 100.");
      }
      // A concurrent replacement must not make the current snapshot appear twice.
      return database.transaction(
        async (tx) => {
          const current = await readAccounts(tx, ownerId);
          if (!current.importedAt) {
            return [];
          }
          const history = await tx
            .select()
            .from(ledgerHistory)
            .where(eq(ledgerHistory.ownerId, ownerId))
            .orderBy(desc(ledgerHistory.importedAt))
            .limit(limit - 1);
          return [
            current,
            ...history.map(({ accounts, importedAt, source }) => ({
              accounts,
              importedAt: importedAt.toISOString(),
              source,
            })),
          ];
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
    async replaceAccounts(
      ownerId: string,
      accounts: readonly ImportedLedgerAccount[],
      importedAt: Date,
      confirmation?: ConfirmedSnapshot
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
        // The first import has no row to lock. Serialize reading the old snapshot,
        // checking the expected version and archiving it with all other owner writes.
        await tx.execute(
          sql`select pg_advisory_xact_lock(41323, hashtext(${ownerId}))`
        );
        const previous = await readAccounts(tx, ownerId);
        const source = confirmation?.source ?? "ths";
        if (
          confirmation &&
          !shouldPublishSnapshot(previous, accounts, importedAt, confirmation)
        ) {
          return previous;
        }

        // An older in-flight read cannot publish over a newer committed import.
        const accepted = await tx
          .insert(ledgerImports)
          .values({ ownerId, importedAt, source })
          .onConflictDoUpdate({
            target: ledgerImports.ownerId,
            set: { importedAt, source },
            setWhere: lt(ledgerImports.importedAt, importedAt),
          })
          .returning({ ownerId: ledgerImports.ownerId });

        if (accepted.length > 0) {
          if (previous.importedAt && previous.source) {
            await tx.insert(ledgerHistory).values({
              ownerId,
              importedAt: new Date(previous.importedAt),
              source: previous.source,
              accounts: previous.accounts,
            });
          }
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
