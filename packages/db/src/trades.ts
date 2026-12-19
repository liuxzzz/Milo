import { randomUUID } from "node:crypto";
import {
  type TradeEntry,
  type TradeJournal,
  tradeJournalSchema,
} from "@milo/contracts";
import { and, eq } from "drizzle-orm";
import type { createDatabase } from "./index.js";
import { tradeJournals } from "./schema.js";

type Database = ReturnType<typeof createDatabase>["db"];
export class TradeJournalConflict extends Error {}
const empty = (revision: string | null): TradeJournal => ({
  revision,
  importedAt: null,
  entries: [],
});

export function tradeRepository(db: Database, ownerId: string) {
  if (!ownerId.trim()) {
    throw new Error("Missing journal owner");
  }
  const owner = eq(tradeJournals.ownerId, ownerId);
  const version = (revision: string) =>
    and(owner, eq(tradeJournals.revision, revision));
  const read = async (): Promise<TradeJournal> => {
    const [row] = await db.select().from(tradeJournals).where(owner);
    if (!row) {
      return empty(null);
    }
    const journal = tradeJournalSchema.parse({
      ...row,
      importedAt: row.importedAt.toISOString(),
    });
    return journal.entries.length ? journal : empty(journal.revision);
  };
  return {
    read,
    async replace(expectedRevision: string | null, entries: TradeEntry[]) {
      if (!entries.length) {
        throw new RangeError("Use clear to remove journal entries");
      }
      const current = await read();
      // Retrying the same confirmed upload after a lost response is a no-op.
      if (
        current.revision &&
        JSON.stringify(current.entries) === JSON.stringify(entries)
      ) {
        return current;
      }
      const revision = randomUUID();
      const importedAt = new Date();
      const values = { revision, importedAt, entries };
      const saved = expectedRevision
        ? await db
            .update(tradeJournals)
            .set(values)
            .where(version(expectedRevision))
            .returning({ revision: tradeJournals.revision })
        : await db
            .insert(tradeJournals)
            .values({ ...values, ownerId })
            .onConflictDoNothing()
            .returning({ revision: tradeJournals.revision });
      if (!saved.length) {
        throw new TradeJournalConflict();
      }
      return { entries, revision, importedAt: importedAt.toISOString() };
    },
    async clear(expectedRevision: string) {
      // Keep a new version so a delayed first import (expectedRevision: null)
      // cannot recreate the journal after the owner cleared it.
      const [cleared] = await db
        .update(tradeJournals)
        .set({ revision: randomUUID(), entries: [] })
        .where(version(expectedRevision))
        .returning({ revision: tradeJournals.revision });
      if (!cleared) {
        throw new TradeJournalConflict();
      }
      return empty(cleared.revision);
    },
  };
}
