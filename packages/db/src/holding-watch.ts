import { randomUUID } from "node:crypto";
import {
  type ChangeWatch,
  changeWatchSchema,
  type HoldingAlert,
  type HoldingWatchResult,
  holdingAlertSchema,
  holdingInboxSchema,
  holdingWatchResultSchema,
  type InvestmentPreferences,
  type LedgerAccountList,
  ledgerAccountListSchema,
  readHoldingAlertSchema,
  type WatchCheck,
  type WatchStatus,
  watchStatusSchema,
} from "@milo/contracts";
import { and, asc, count, desc, eq, gt, isNull, lt, sql } from "drizzle-orm";
import type { createDatabase } from "./index.js";
import { readAccounts } from "./ledger-repository.js";
import {
  holdingAlerts as alerts,
  ledgerHistory as history,
  ledgerImports as imports,
  investmentProfiles,
  holdingWatches as watches,
} from "./schema.js";

type Db = Pick<
  ReturnType<typeof createDatabase>["db"],
  "select" | "transaction" | "update"
>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Read = Pick<Db, "select">;
type Alert = typeof alerts.$inferSelect;
type Build = (input: {
  previous: LedgerAccountList;
  current: LedgerAccountList;
  profile: InvestmentPreferences | null;
}) => HoldingWatchResult;
const pageSize = 6;
const baseline: WatchCheck = {
  status: "baseline",
  compared: 0,
  skipped: 0,
  changes: 0,
  crossings: 0,
  limit: "none",
};

function external(row: Alert): HoldingAlert {
  return holdingAlertSchema.parse({
    id: row.id,
    source: row.source,
    result: row.result,
    previous: row.previous.toISOString(),
    current: row.current.toISOString(),
    readAt: row.readAt?.toISOString() ?? null,
  });
}
export async function unreadHoldingAlerts(db: Read, owner: string) {
  const [row] = await db
    .select({ total: count() })
    .from(alerts)
    .where(and(eq(alerts.ownerId, owner), isNull(alerts.readAt)));
  return row?.total ?? 0;
}

export async function watchStatus(
  db: Read,
  owner: string
): Promise<WatchStatus> {
  const [row] = await db
    .select({ watch: watches, latest: imports.importedAt })
    .from(watches)
    .leftJoin(imports, eq(imports.ownerId, watches.ownerId))
    .where(eq(watches.ownerId, owner));
  if (!row) {
    return {
      revision: null,
      enabled: false,
      pending: false,
      through: null,
      last: null,
      unread: 0,
    };
  }
  const { watch, latest } = row;
  return watchStatusSchema.parse({
    revision: watch.revision,
    enabled: watch.enabled,
    through: watch.through?.toISOString() ?? null,
    last: watch.last,
    pending: Boolean(
      watch.enabled && latest && (!watch.through || latest > watch.through)
    ),
    unread: await unreadHoldingAlerts(db, owner),
  });
}
async function save(tx: Tx, ownerId: string, input: ChangeWatch) {
  const { expectedRevision, enabled } = changeWatchSchema.parse(input);
  // Serialize opt-in with the first import even if neither row exists yet.
  await tx.execute(
    sql`select pg_advisory_xact_lock(41323, hashtext(${ownerId}))`
  );
  const [prior] = await tx
    .select()
    .from(watches)
    .where(eq(watches.ownerId, ownerId))
    .for("update");
  if (
    (prior?.revision ?? null) !== expectedRevision ||
    (prior?.enabled ?? false) === enabled
  ) {
    return null;
  }
  const [latest] = await tx
    .select({ time: imports.importedAt })
    .from(imports)
    .where(eq(imports.ownerId, ownerId));
  const through = enabled && latest ? latest.time : null;
  const fields = {
    revision: randomUUID(),
    enabled,
    through,
    last: through ? baseline : null,
  };
  if (prior) {
    await tx.update(watches).set(fields).where(eq(watches.ownerId, ownerId));
  } else {
    await tx.insert(watches).values({ ownerId, ...fields });
  }
  return watchStatus(tx, ownerId);
}
async function page(tx: Tx, ownerId: string, before?: string) {
  const owner = eq(alerts.ownerId, ownerId);
  const cursor =
    before === undefined
      ? undefined
      : tx
          .select({ current: alerts.current })
          .from(alerts)
          .where(
            and(
              owner,
              eq(alerts.id, readHoldingAlertSchema.shape.id.parse(before))
            )
          );
  const rows = await tx
    .select()
    .from(alerts)
    .where(and(owner, cursor && lt(alerts.current, cursor)))
    .orderBy(desc(alerts.current))
    .limit(pageSize + 1);
  const items = rows.slice(0, pageSize).map(external);
  return holdingInboxSchema.parse({
    watch: await watchStatus(tx, ownerId),
    items,
    before: rows.length > pageSize ? items.at(-1)?.id : null,
  });
}
async function read(db: Db, ownerId: string, id: string, now: Date) {
  const key = and(
    eq(alerts.ownerId, ownerId),
    eq(alerts.id, readHoldingAlertSchema.shape.id.parse(id))
  );
  const [updated] = await db
    .update(alerts)
    .set({ readAt: now })
    .where(and(key, isNull(alerts.readAt)))
    .returning();
  if (updated) {
    return external(updated);
  }
  const [existing] = await db.select().from(alerts).where(key);
  return existing ? external(existing) : null;
}
function archived(row: typeof history.$inferSelect) {
  return ledgerAccountListSchema.parse({
    accounts: row.accounts,
    source: row.source,
    importedAt: row.importedAt.toISOString(),
  });
}

// An archived predecessor, its successor and a possibly newer live snapshot
// must all belong to one import sequence. Lock the live watermark before
// choosing the next pair. Imports never wait on a watch row.
async function nextPair(tx: Tx, ownerId: string, through: Date | null) {
  const [latest] = await tx
    .select({ time: imports.importedAt })
    .from(imports)
    .where(
      and(
        eq(imports.ownerId, ownerId),
        through ? gt(imports.importedAt, through) : undefined
      )
    )
    .for("share");
  if (!latest) {
    return;
  }
  const owner = eq(history.ownerId, ownerId);
  const [next] = await tx
    .select()
    .from(history)
    .where(and(owner, through ? gt(history.importedAt, through) : undefined))
    .orderBy(asc(history.importedAt))
    .limit(1);
  const current = next ? archived(next) : await readAccounts(tx, ownerId);
  if (!through) {
    return { current };
  }
  const [prior] = await tx
    .select()
    .from(history)
    .where(and(owner, eq(history.importedAt, through)));
  return { current, previous: prior ? archived(prior) : undefined };
}
async function tick(tx: Tx, ownerId: string, build: Build) {
  const key = eq(watches.ownerId, ownerId);
  const [watch] = await tx
    .select()
    .from(watches)
    .where(and(key, eq(watches.enabled, true)))
    .for("update", { skipLocked: true });
  if (!watch) {
    return false;
  }
  const pair = await nextPair(tx, ownerId, watch.through);
  if (!pair) {
    return false;
  }
  const { current, previous } = pair;
  if (!(current.importedAt && current.source)) {
    throw new Error("Missing holding snapshot metadata");
  }
  const through = new Date(current.importedAt);
  let last = baseline;
  if (previous?.importedAt) {
    const [settings] = await tx
      .select({ profile: investmentProfiles.profile })
      .from(investmentProfiles)
      .where(eq(investmentProfiles.ownerId, ownerId));
    const result = holdingWatchResultSchema.parse(
      build({ current, previous, profile: settings?.profile ?? null })
    );
    last = result.check;
    if (last.changes || last.crossings) {
      const record = {
        ownerId,
        id: randomUUID(),
        source: current.source,
        current: through,
        previous: new Date(previous.importedAt),
        result,
        readAt: null,
      };
      external(record);
      await tx.insert(alerts).values(record);
    }
  }
  await tx.update(watches).set({ through, last }).where(key);
  return true;
}
export function holdingWatchRepository(db: Db, ownerId = "local") {
  if (!ownerId.trim()) {
    throw new Error("A holding watch owner is required");
  }
  return {
    inbox: (before?: string) =>
      db.transaction((tx) => page(tx, ownerId, before), {
        isolationLevel: "repeatable read",
        accessMode: "read only",
      }),
    save: (input: ChangeWatch) =>
      db.transaction((tx) => save(tx, ownerId, input)),
    read: (id: string, now: Date) => read(db, ownerId, id, now),
    tick: (build: Build) => db.transaction((tx) => tick(tx, ownerId, build)),
  };
}
