import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  type StoredThsMonth,
  type ThsMonth,
  type ThsMonthSummary,
  thsMonthKey,
  thsMonthSchema,
} from "@milo/contracts";
import { and, asc, between, desc, eq, sql } from "drizzle-orm";
import type { createDatabase } from "./index.js";
import { thsMonthHistory, thsMonths } from "./schema.js";

type Database = ReturnType<typeof createDatabase>["db"];
export class ThsHistoryConflict extends Error {}

function ownedBy(ownerId: string) {
  if (!ownerId.trim()) {
    throw new Error("A history owner is required.");
  }
  return eq(thsMonths.ownerId, ownerId);
}

export function storedThsMonth(
  row: typeof thsMonths.$inferSelect
): StoredThsMonth {
  const { month, through, accounts, revision, importedAt } = row;
  return {
    ...thsMonthSchema.parse({ month, through, accounts }),
    revision,
    importedAt: importedAt.toISOString(),
  };
}

// Directory order may change between reads. Preserve every individual row,
// including same-day fills with identical amounts and no provider trade ID.
function sameContents(previous: ThsMonth, next: ThsMonth) {
  const byId = (data: ThsMonth) =>
    new Map(data.accounts.map((item) => [item.externalId, item]));
  return (
    previous.through === next.through &&
    isDeepStrictEqual(byId(previous), byId(next))
  );
}

export function createThsHistoryRepository(
  db: Pick<Database, "transaction" | "select">
) {
  return {
    async read(ownerId: string, month: string): Promise<StoredThsMonth | null> {
      const [row] = await db
        .select()
        .from(thsMonths)
        .where(
          and(ownedBy(ownerId), eq(thsMonths.month, thsMonthKey.parse(month)))
        );
      return row ? storedThsMonth(row) : null;
    },
    async readRange(
      ownerId: string,
      firstMonth: string,
      lastMonth: string
    ): Promise<StoredThsMonth[]> {
      const owner = ownedBy(ownerId);
      const first = thsMonthKey.parse(firstMonth);
      const last = thsMonthKey.parse(lastMonth);
      if (first > last) {
        throw new RangeError("History months must be in chronological order.");
      }
      // One statement reads current revisions from the same PostgreSQL snapshot.
      const rows = await db
        .select()
        .from(thsMonths)
        .where(and(owner, between(thsMonths.month, first, last)))
        .orderBy(asc(thsMonths.month));
      return rows.map(storedThsMonth);
    },
    async list(ownerId: string): Promise<ThsMonthSummary[]> {
      const rows = await db
        .select({
          month: thsMonths.month,
          through: thsMonths.through,
          importedAt: thsMonths.importedAt,
          revision: thsMonths.revision,
          accountCount: thsMonths.accountCount,
          transactionCount: thsMonths.transactionCount,
        })
        .from(thsMonths)
        .where(ownedBy(ownerId))
        .orderBy(desc(thsMonths.month));
      return rows.map(({ importedAt, ...summary }) => ({
        ...summary,
        importedAt: importedAt.toISOString(),
      }));
    },
    async save(
      ownerId: string,
      data: ThsMonth,
      started: Date,
      expectedRevision: string | null
    ): Promise<StoredThsMonth> {
      const next = thsMonthSchema.parse(data);
      const { month, accounts } = next;
      const where = and(ownedBy(ownerId), eq(thsMonths.month, month));
      const importedAt = new Date(started);
      if (!Number.isFinite(importedAt.getTime())) {
        throw new RangeError("A valid history import time is required.");
      }
      return await db.transaction(async (tx) => {
        // A first import has no row to lock yet. Serialize only this period
        // while checking the revision, archiving and publishing its successor.
        const key = `${ownerId}/${month}`;
        await tx.execute(
          sql`select pg_advisory_xact_lock(41324, hashtext(${key}))`
        );
        const [old] = await tx.select().from(thsMonths).where(where);
        if (old && sameContents(old, next)) {
          return storedThsMonth(old);
        }
        if (
          (old?.revision ?? null) !== expectedRevision ||
          (old && (importedAt <= old.importedAt || next.through < old.through))
        ) {
          throw new ThsHistoryConflict();
        }
        const revision = randomUUID();
        const values = {
          ...next,
          importedAt,
          revision,
          accountCount: accounts.length,
          transactionCount: accounts.reduce(
            (count, account) => count + account.transactions.length,
            0
          ),
        };
        if (old) {
          await tx.insert(thsMonthHistory).values({
            ownerId,
            month,
            through: old.through,
            accounts: old.accounts,
            importedAt: old.importedAt,
            revision: old.revision,
          });
          await tx.update(thsMonths).set(values).where(where);
        } else {
          await tx.insert(thsMonths).values({ ownerId, ...values });
        }
        return { ...next, revision, importedAt: importedAt.toISOString() };
      });
    },
  };
}
