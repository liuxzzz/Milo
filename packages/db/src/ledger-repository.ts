import { isDeepStrictEqual } from "node:util";
import {
  type LedgerAccountList,
  type LedgerHolding,
  ledgerAccountSchema,
} from "@milo/contracts";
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
  totalAsset?: string | undefined;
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

const snapshotColumns = {
  importedAt: ledgerImports.importedAt,
  source: ledgerImports.source,
};

function snapshotVersion(
  row?: Pick<typeof ledgerImports.$inferSelect, "source" | "importedAt">
) {
  return {
    importedAt: row?.importedAt.toISOString() ?? null,
    source: row?.source ?? null,
  };
}

const isoDay = /^(?!0000)\d{4}-\d{2}-\d{2}$/u;
function validDay(value: string) {
  const date = new Date(value);
  return (
    isoDay.test(value) &&
    Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === value
  );
}

// Restrict history in PostgreSQL, before transferring the holdings JSON.
// Local provider timestamps already refer to Shanghai. Only an explicit
// offset needs conversion. A malformed legacy stamp must not fail the read.
function positionBoundary(start: string, end: string) {
  return sql`exists (
    select 1 from jsonb_array_elements(${ledgerHistory.accounts}) as a(book)
    cross join lateral (select btrim(book->>'sourceAsOf') as raw_stamp) as s
    cross join lateral (
      select case when raw_stamp ~ '^[0-9]{4}/[0-9]{2}/[0-9]{2}'
        then replace(left(raw_stamp, 10), '/', '-') || substr(raw_stamp, 11)
        else raw_stamp end as stamp
    ) as t
    where (case
      when stamp ~ '^[0-9]{8}$' and pg_input_is_valid(stamp, 'date')
        then stamp::date
      when stamp ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}([ T]([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9]([.][0-9]+)?)?(Z|[+-][0-9]{2}:?[0-9]{2})?)?$'
        and pg_input_is_valid(stamp, 'timestamptz')
        then case
          when stamp ~ '(Z|[+-][0-9]{2}:?[0-9]{2})$'
            then (stamp::timestamptz at time zone 'Asia/Shanghai')::date
          else stamp::timestamp::date
        end
    end) in (${start}::date - 1, ${end}::date)
  )`;
}

export async function readAccounts(
  database: Pick<Database, "select">,
  ownerId: string
): Promise<LedgerAccountList> {
  // One statement gives the timestamp and all accounts the same MVCC snapshot.
  const rows = await database
    .select({
      ...snapshotColumns,
      account: {
        externalId: ledgerAccounts.externalId,
        name: ledgerAccounts.name,
        currency: ledgerAccounts.currency,
        totalAsset: ledgerAccounts.totalAsset,
        holdings: ledgerAccounts.holdings,
        sourceAsOf: ledgerAccounts.sourceAsOf,
      },
    })
    .from(ledgerImports)
    .leftJoin(ledgerAccounts, eq(ledgerImports.ownerId, ledgerAccounts.ownerId))
    .where(eq(ledgerImports.ownerId, ownerId))
    .orderBy(ledgerAccounts.externalId);
  return {
    accounts: rows.flatMap(({ account }) => {
      if (!account) {
        return [];
      }
      const { totalAsset, ...rest } = account;
      return [
        {
          ...rest,
          ...(totalAsset === null ? {} : { totalAsset }),
          holdingsImported: account.holdings !== null,
          holdings: account.holdings ?? [],
        },
      ];
    }),
    importedAt: rows[0]?.importedAt.toISOString() ?? null,
    ...(rows[0] ? { source: rows[0].source } : {}),
  };
}

export function createLedgerRepository(
  database: Pick<Database, "select" | "transaction">
) {
  return {
    async version(ownerId: string) {
      requireOwner(ownerId);
      const [row] = await database
        .select(snapshotColumns)
        .from(ledgerImports)
        .where(eq(ledgerImports.ownerId, ownerId));
      return snapshotVersion(row);
    },
    // Keep the version and count in one statement. Never transfer the account
    // directory or holdings JSON for a status request.
    async status(ownerId: string) {
      requireOwner(ownerId);
      const [row] = await database
        .select({
          ...snapshotColumns,
          holdingCount:
            sql`coalesce(sum(jsonb_array_length(${ledgerAccounts.holdings})), 0)`.mapWith(
              Number
            ),
        })
        .from(ledgerImports)
        .leftJoin(
          ledgerAccounts,
          eq(ledgerImports.ownerId, ledgerAccounts.ownerId)
        )
        .where(eq(ledgerImports.ownerId, ownerId))
        .groupBy(ledgerImports.ownerId);
      return { ...snapshotVersion(row), holdingCount: row?.holdingCount ?? 0 };
    },
    listAccounts(ownerId: string) {
      requireOwner(ownerId);
      return readAccounts(database, ownerId);
    },
    positionSnapshots(
      ownerId: string,
      start: string,
      end: string
    ): Promise<LedgerAccountList[]> {
      requireOwner(ownerId);
      if (!(validDay(start) && validDay(end)) || start > end) {
        throw new RangeError("A valid position date range is required.");
      }
      return database.transaction(
        async (tx) => {
          const current = await readAccounts(tx, ownerId);
          if (current.source !== "ths" || !current.importedAt) {
            return [];
          }
          const history = await tx
            .select()
            .from(ledgerHistory)
            .where(
              and(
                eq(ledgerHistory.ownerId, ownerId),
                eq(ledgerHistory.source, "ths"),
                positionBoundary(start, end)
              )
            )
            .orderBy(desc(ledgerHistory.importedAt));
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
    recentSnapshots(
      ownerId: string,
      limit: number
    ): Promise<LedgerAccountList[]> {
      requireOwner(ownerId);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new RangeError("Snapshot limit must be between 1 and 100.");
      }
      if (limit === 1) {
        return readAccounts(database, ownerId).then((current) =>
          current.importedAt ? [current] : []
        );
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
        ({ externalId, name, currency, holdings, sourceAsOf, totalAsset }) => {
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
          if (
            totalAsset !== undefined &&
            (confirmation?.source === "csv" ||
              externalId.startsWith("fund:") ||
              !ledgerAccountSchema.shape.totalAsset.safeParse(totalAsset)
                .success)
          ) {
            throw new Error("Invalid stock account total assets.");
          }
          ids.add(externalId);
          return {
            ownerId,
            externalId,
            name,
            currency: currency ?? null,
            totalAsset: totalAsset ?? null,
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
                  totalAsset: sql`excluded.total_asset`,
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
