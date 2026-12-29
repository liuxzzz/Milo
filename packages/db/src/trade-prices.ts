import { randomUUID } from "node:crypto";
import {
  type TradePrice,
  type TradePriceBook,
  tradePriceBookSchema,
  tradePricesSchema,
} from "@milo/contracts";
import { and, eq } from "drizzle-orm";
import type { createDatabase } from "./index.js";
import { tradePriceBooks as books } from "./schema.js";

type Database = ReturnType<typeof createDatabase>["db"];
function snapshot(data: typeof books.$inferSelect): TradePriceBook {
  return tradePriceBookSchema.parse({
    rows: data.rows,
    revision: data.revision,
    importedAt: data.importedAt.toISOString(),
  });
}
export function tradePriceRepository(db: Database, ownerId: string) {
  if (!ownerId.trim()) {
    throw new Error("A price book needs an owner.");
  }
  return {
    async read(): Promise<TradePriceBook> {
      const [found] = await db
        .select()
        .from(books)
        .where(eq(books.ownerId, ownerId));
      return found
        ? snapshot(found)
        : { rows: [], revision: null, importedAt: null };
    },
    // An empty replacement keeps a revision so stale tabs cannot undo a clear.
    async replace(expectedRevision: string | null, rows: TradePrice[]) {
      const values = {
        rows: tradePricesSchema.parse(rows),
        revision: randomUUID(),
        importedAt: new Date(),
      };
      const [saved] =
        expectedRevision === null
          ? await db
              .insert(books)
              .values({ ownerId, ...values })
              .onConflictDoNothing()
              .returning()
          : await db
              .update(books)
              .set(values)
              .where(
                and(
                  eq(books.ownerId, ownerId),
                  eq(books.revision, expectedRevision)
                )
              )
              .returning();
      return saved ? snapshot(saved) : null;
    },
  };
}
