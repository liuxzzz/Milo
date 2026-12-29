import { randomUUID } from "node:crypto";
import {
  type InvestmentProfileSnapshot,
  type PeriodicBody,
  type PeriodicCadence,
  type PeriodicDigest,
  type PeriodicEdition,
  type PeriodicInbox,
  type PeriodicPlan,
  periodicCadenceSchema,
  periodicDigestSchema,
  periodicEditionSchema,
  periodicPlanSchema,
  type ReadPeriodicEdition,
  readPeriodicEditionSchema,
  type SavePeriodicPlan,
  type StoredThsMonth,
  savePeriodicPlanSchema,
} from "@milo/contracts";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { unreadHoldingAlerts, watchStatus } from "./holding-watch.js";
import type { createDatabase } from "./index.js";
import {
  periodicEditions as editions,
  investmentProfiles,
  periodicPlans as plans,
  thsMonths,
} from "./schema.js";
import { storedThsMonth } from "./ths-history.js";

type Database = Pick<
  ReturnType<typeof createDatabase>["db"],
  "insert" | "select" | "transaction" | "update"
>;
type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Plan = typeof plans.$inferSelect;
type Edition = typeof editions.$inferSelect;
type Range = Pick<PeriodicEdition, "start" | "end">;
type Period = (dueAt: string) => Range & { nextDueAt: string };
type Build = (
  input: Range & {
    months: StoredThsMonth[];
    profile: InvestmentProfileSnapshot;
  }
) => PeriodicDigest;
const pageSize = 8;

function planResult({
  ownerId: _ownerId,
  nextDueAt,
  ...fields
}: Plan): PeriodicPlan {
  return periodicPlanSchema.parse({
    ...fields,
    nextDueAt: nextDueAt?.toISOString() ?? null,
  });
}
function editionResult({
  ownerId: _ownerId,
  createdAt,
  updatedAt,
  readAt,
  ...fields
}: Edition): PeriodicEdition {
  return periodicEditionSchema.parse({
    ...fields,
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
    readAt: readAt?.toISOString() ?? null,
  });
}

function planKey(ownerId: string, cadence: PeriodicCadence) {
  return and(eq(plans.ownerId, ownerId), eq(plans.cadence, cadence));
}

async function savePlan(
  db: Database,
  ownerId: string,
  input: SavePeriodicPlan,
  firstDueAt: string
) {
  const { cadence, expectedRevision, enabled, alertMode } =
    savePeriodicPlanSchema.parse(input);
  const revision = randomUUID();
  const nextDueAt = enabled
    ? new Date(periodicPlanSchema.shape.nextDueAt.unwrap().parse(firstDueAt))
    : null;
  const values = { ownerId, cadence, enabled, alertMode, revision, nextDueAt };
  // A worker may have advanced a still-enabled schedule since the settings
  // were opened. Changing alerts must preserve the cursor under the row lock.
  const [row] = expectedRevision
    ? await db
        .update(plans)
        .set({
          enabled,
          alertMode,
          revision,
          nextDueAt: nextDueAt
            ? sql`coalesce(${plans.nextDueAt}, ${nextDueAt.toISOString()}::timestamptz)`
            : null,
        })
        .where(
          and(planKey(ownerId, cadence), eq(plans.revision, expectedRevision))
        )
        .returning()
    : await db.insert(plans).values(values).onConflictDoNothing().returning();
  return row ? planResult(row) : null;
}

async function markRead(
  db: Database,
  ownerId: string,
  input: ReadPeriodicEdition,
  now: Date
) {
  const { id, revision } = readPeriodicEditionSchema.parse(input);
  const key = and(
    eq(editions.ownerId, ownerId),
    eq(editions.id, id),
    eq(editions.revision, revision)
  );
  // An old tab cannot acknowledge the new digest after a gap was filled.
  const [updated] = await db
    .update(editions)
    .set({ readAt: now })
    .where(and(key, isNull(editions.readAt)))
    .returning();
  if (updated) {
    return editionResult(updated);
  }
  const [existing] = await db.select().from(editions).where(key);
  return existing ? editionResult(existing) : null;
}

async function unread(db: Pick<Database, "select">, ownerId: string) {
  const [row] = await db
    .select({ total: count() })
    .from(editions)
    .where(
      and(
        eq(editions.ownerId, ownerId),
        eq(editions.alert, true),
        isNull(editions.readAt)
      )
    );
  return row?.total ?? 0;
}

async function inbox(
  tx: Tx,
  ownerId: string,
  before?: string
): Promise<PeriodicInbox> {
  const owner = eq(editions.ownerId, ownerId);
  const settings = await tx
    .select()
    .from(plans)
    .where(eq(plans.ownerId, ownerId))
    .orderBy(desc(plans.cadence));
  // Both sides of the cursor use the same owner. Unknown IDs yield an empty page.
  const cursor =
    before === undefined
      ? undefined
      : tx
          .select({ createdAt: editions.createdAt, id: editions.id })
          .from(editions)
          .where(
            and(
              owner,
              eq(editions.id, readPeriodicEditionSchema.shape.id.parse(before))
            )
          );
  const page = await tx
    .select()
    .from(editions)
    .where(
      and(
        owner,
        cursor && sql`(${editions.createdAt}, ${editions.id}) < ${cursor}`
      )
    )
    .orderBy(desc(editions.createdAt), desc(editions.id))
    .limit(pageSize + 1);
  const items = page.slice(0, pageSize).map(editionResult);
  const watch = await watchStatus(tx, ownerId);
  return {
    plans: settings.map(planResult),
    ...(watch.revision ? { watch } : {}),
    unread: (await unread(tx, ownerId)) + watch.unread,
    items,
    before: page.length > pageSize ? (items.at(-1)?.id ?? null) : null,
  };
}

// A weekly period can span two adjacent months. Join just the coverage
// columns before fetching any private account data. An unavailable older
// edition must not hide a later gap whose sources are already complete.
async function repairable(tx: Tx, plan: Plan) {
  const first = alias(thsMonths, "first_month");
  const last = alias(thsMonths, "last_month");
  const firstCovered = sql`${first.through} >= date_trunc('month', ${editions.end}::timestamp)::date - 1`;
  const lastCovered = gte(last.through, editions.end);
  const complete = sql`coalesce(${firstCovered} and ${lastCovered}, false)`;
  // Only a two-month gap can shrink without being ready to publish.
  const partial = and(
    sql`jsonb_array_length(${editions.body}->'months') = 2`,
    or(firstCovered, lastCovered)
  );
  const [gap] = await tx
    .select({ id: editions.id, start: editions.start, end: editions.end })
    .from(editions)
    .leftJoin(
      first,
      and(
        eq(first.ownerId, editions.ownerId),
        eq(first.month, sql`to_char(${editions.start}, 'YYYY-MM')`)
      )
    )
    .leftJoin(
      last,
      and(
        eq(last.ownerId, editions.ownerId),
        eq(last.month, sql`to_char(${editions.end}, 'YYYY-MM')`)
      )
    )
    .where(
      and(
        eq(editions.ownerId, plan.ownerId),
        eq(editions.cadence, plan.cadence),
        sql`${editions.body}->>'kind' = 'missing'`,
        or(complete, partial)
      )
    )
    .orderBy(desc(complete), asc(editions.start))
    .limit(1);
  return gap;
}

function requiredThrough({ start, end }: Range) {
  const first = start.slice(0, 7);
  const last = end.slice(0, 7);
  if (first === last) {
    return [end];
  }
  const boundary = new Date(`${last}-01T00:00:00Z`);
  boundary.setUTCDate(0);
  const earlier = boundary.toISOString().slice(0, 10);
  if (!earlier.startsWith(first)) {
    throw new RangeError("Invalid periodic review range");
  }
  return [earlier, end];
}

async function buildBody(
  tx: Tx,
  ownerId: string,
  { start, end }: Range,
  build: Build
): Promise<PeriodicBody> {
  const through = requiredThrough({ start, end });
  const keys = through.map((date) => date.slice(0, 7));
  // A single statement binds the report to one snapshot of the books and
  // profile. The synchronous builder has no database or provider handles.
  const rows = await tx
    .select({
      book: thsMonths,
      profile: investmentProfiles.profile,
      revision: investmentProfiles.revision,
    })
    .from(thsMonths)
    .leftJoin(
      investmentProfiles,
      eq(investmentProfiles.ownerId, thsMonths.ownerId)
    )
    .where(and(eq(thsMonths.ownerId, ownerId), inArray(thsMonths.month, keys)))
    .orderBy(asc(thsMonths.month));
  const missing = keys.filter(
    (key, i) =>
      !rows.some(
        ({ book }) => book.month === key && book.through >= (through[i] ?? end)
      )
  );
  if (missing.length) {
    return { kind: "missing", months: missing };
  }
  const months = rows.map(({ book }) => storedThsMonth(book));
  const profile = {
    profile: rows[0]?.profile ?? null,
    revision: rows[0]?.revision ?? null,
  };
  const report = periodicDigestSchema.parse(
    build({ start, end, months, profile })
  );
  if (
    report.profileRevision !== rows[0]?.revision ||
    report.sources.length !== rows.length ||
    !rows.every(({ book }, index) => {
      const source = report.sources[index];
      return (
        source?.month === book.month &&
        source.through === book.through &&
        source.revision === book.revision &&
        source.importedAt === book.importedAt.toISOString()
      );
    })
  ) {
    throw new Error("Periodic report does not match the source revisions");
  }
  return { kind: "ready", report };
}

function publication(plan: Plan, body: PeriodicBody, now: Date) {
  return {
    revision: randomUUID(),
    updatedAt: now,
    readAt: null,
    body,
    alert:
      body.kind === "missing" ||
      plan.alertMode === "all" ||
      (body.report.habits?.deviations ?? 0) > 0,
  };
}

async function publishDue(
  tx: Tx,
  plan: Plan,
  dueAt: Date,
  now: Date,
  period: Period,
  build: Build
) {
  const { start, end, nextDueAt } = period(dueAt.toISOString());
  const next = new Date(
    periodicPlanSchema.shape.nextDueAt.unwrap().parse(nextDueAt)
  );
  if (!(next > dueAt) || start > end) {
    throw new RangeError("Periodic schedule must advance");
  }
  const { ownerId, cadence } = plan;
  const [published] = await tx
    .select({ id: editions.id })
    .from(editions)
    .where(
      and(
        eq(editions.ownerId, ownerId),
        eq(editions.cadence, cadence),
        eq(editions.start, start)
      )
    );
  // A re-enabled plan may revisit an edition which has already been published.
  if (!published) {
    const body = await buildBody(tx, ownerId, { start, end }, build);
    const edition = {
      id: randomUUID(),
      ownerId,
      cadence,
      start,
      end,
      createdAt: now,
      ...publication(plan, body, now),
    };
    editionResult(edition);
    await tx.insert(editions).values(edition);
  }
  await tx
    .update(plans)
    .set({ nextDueAt: next })
    .where(planKey(ownerId, cadence));
}

async function tick(
  tx: Tx,
  ownerId: string,
  cadence: PeriodicCadence,
  now: Date,
  period: Period,
  build: Build
) {
  const [plan] = await tx
    .select()
    .from(plans)
    .where(and(planKey(ownerId, cadence), eq(plans.enabled, true)))
    .for("update", { skipLocked: true });
  if (!plan?.nextDueAt) {
    return false;
  }
  if (plan.nextDueAt <= now) {
    await publishDue(tx, plan, plan.nextDueAt, now, period, build);
    return true;
  }
  const gap = await repairable(tx, plan);
  if (!gap) {
    return false;
  }
  const body = await buildBody(tx, ownerId, gap, build);
  // Narrowing a missing notice preserves its read status. Only a new digest
  // becomes unread and applies the currently configured alert policy.
  const changes =
    body.kind === "ready"
      ? publication(plan, body, now)
      : { body, revision: randomUUID(), updatedAt: now };
  const updated = await tx
    .update(editions)
    .set(changes)
    .where(
      and(eq(editions.id, gap.id), sql`${editions.body}->>'kind' = 'missing'`)
    )
    .returning();
  const saved = updated.at(0);
  if (!saved) {
    return false;
  }
  editionResult(saved);
  return true;
}

export function periodicRepository(db: Database, ownerId = "local") {
  if (!ownerId.trim()) {
    throw new Error("A periodic review owner is required");
  }
  return {
    save: (input: SavePeriodicPlan, firstDueAt: string) =>
      savePlan(db, ownerId, input, firstDueAt),
    read: (input: ReadPeriodicEdition, now: Date) =>
      markRead(db, ownerId, input, now),
    unread: () =>
      db.transaction(
        async (tx) =>
          (await unread(tx, ownerId)) +
          (await unreadHoldingAlerts(tx, ownerId)),
        { isolationLevel: "repeatable read", accessMode: "read only" }
      ),
    inbox: (before?: string) =>
      db.transaction((tx) => inbox(tx, ownerId, before), {
        isolationLevel: "repeatable read",
        accessMode: "read only",
      }),
    tick(cadence: PeriodicCadence, now: Date, period: Period, build: Build) {
      periodicCadenceSchema.parse(cadence);
      if (!Number.isFinite(now.getTime())) {
        throw new RangeError("A valid review time is required");
      }
      // The plan row serializes publishing, gap repair, and schedule edits.
      // Any builder or database error rolls back both edition and cursor.
      return db.transaction((tx) =>
        tick(tx, ownerId, cadence, now, period, build)
      );
    },
  };
}
