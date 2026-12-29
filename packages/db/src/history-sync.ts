import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  type HistoryFailure,
  type HistoryJob,
  type HistoryPlan,
  historyGaps,
  historyJobSchema,
  historyStepSchema,
  type StartHistorySync,
  startHistorySyncSchema,
  type ThsMonth,
} from "@milo/contracts";
import { and, eq, inArray, lte, sql } from "drizzle-orm";
import type { createDatabase } from "./index.js";
import { historySyncs as jobs, thsMonths } from "./schema.js";
import {
  createThsHistoryRepository,
  ThsHistoryConflict,
} from "./ths-history.js";

type Db = ReturnType<typeof createDatabase>["db"];
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Job = typeof jobs.$inferSelect;
type Entry = HistoryPlan["entries"][number];
interface Claim {
  attempt: string;
  entry: Entry;
  id: string;
  started: Date;
}
const cooldown = 40_000;
const lease = 180_000;
const live = (status: Job["status"]) =>
  status === "waiting" || status === "running";
function external(row: Job): HistoryJob {
  return historyJobSchema.parse({
    id: row.id,
    status: row.status,
    completed: row.completed,
    startedAt: row.startedAt.toISOString(),
    nextAt: live(row.status) ? row.nextAt.toISOString() : null,
    plan: row.plan,
    failure: row.failure,
  });
}
async function matches(tx: Tx, owner: string, entries: Entry[]) {
  const records = await tx
    .select({
      month: thsMonths.month,
      through: thsMonths.through,
      revision: thsMonths.revision,
    })
    .from(thsMonths)
    .where(
      and(
        eq(thsMonths.ownerId, owner),
        inArray(
          thsMonths.month,
          entries.map((v) => v.month)
        )
      )
    );
  const byMonth = new Map(records.map(({ month, ...rest }) => [month, rest]));
  return entries.every((v) =>
    isDeepStrictEqual(byMonth.get(v.month) ?? null, v.stored)
  );
}
async function start(
  tx: Tx,
  ownerId: string,
  input: StartHistorySync,
  now: Date
) {
  const { expectedId, plan } = startHistorySyncSchema.parse(input);
  await tx.execute(
    sql`select pg_advisory_xact_lock(41327, hashtext(${ownerId}))`
  );
  const [previous] = await tx
    .select()
    .from(jobs)
    .where(eq(jobs.ownerId, ownerId))
    .for("update");
  if (
    (previous?.id ?? null) !== expectedId ||
    (previous && live(previous.status)) ||
    !(await matches(tx, ownerId, plan.entries))
  ) {
    return null;
  }
  const record: Job = {
    ownerId,
    id: randomUUID(),
    plan,
    startedAt: now,
    status: "waiting",
    completed: 0,
    failure: null,
    attempt: null,
    tries: 0,
    nextAt: previous && previous.nextAt > now ? previous.nextAt : now,
  };
  const [saved] = await tx
    .insert(jobs)
    .values(record)
    .onConflictDoUpdate({ target: jobs.ownerId, set: record })
    .returning();
  if (!saved) {
    throw new Error("History sync was not saved");
  }
  return external(saved);
}
function due(owner: string, now: Date) {
  return and(
    eq(jobs.ownerId, owner),
    inArray(jobs.status, ["waiting", "running"]),
    lte(jobs.nextAt, now)
  );
}
function fail(failure: HistoryFailure, now: Date) {
  return {
    status: "failed",
    attempt: null,
    failure,
    nextAt: new Date(now.getTime() + cooldown),
  } as const;
}
// Claim only the current confirmed month. A killed worker can retry once.
// No transaction holds a lock or an open connection during a provider call.
async function claim(
  tx: Tx,
  ownerId: string,
  input: string,
  now: Date
): Promise<Claim | null> {
  const { id } = historyStepSchema.parse({ id: input });
  const key = and(eq(jobs.ownerId, ownerId), eq(jobs.id, id));
  const [row] = await tx
    .select()
    .from(jobs)
    .where(and(key, due(ownerId, now)))
    .for("update", { skipLocked: true });
  if (!row) {
    return null;
  }
  const entry = historyGaps(external(row).plan)[row.completed];
  if (!entry) {
    throw new Error("Missing history step");
  }
  if (row.tries >= 2 || !(await matches(tx, ownerId, [entry]))) {
    await tx
      .update(jobs)
      .set(fail(row.tries >= 2 ? "interrupted" : "changed", now))
      .where(key);
    return null;
  }
  const attempt = randomUUID();
  await tx
    .update(jobs)
    .set({
      status: "running",
      attempt,
      tries: row.tries + 1,
      nextAt: new Date(now.getTime() + lease),
    })
    .where(key);
  return { id, attempt, entry, started: now };
}
type Result = { data: ThsMonth } | { failure: HistoryFailure };
async function publish(
  tx: Tx,
  job: Job,
  claimInfo: Claim,
  result: Result,
  now: Date
) {
  const entries = historyGaps(external(job).plan);
  const entry = entries[job.completed];
  if (!(entry && isDeepStrictEqual(entry, claimInfo.entry))) {
    return fail("changed", now);
  }
  if ("failure" in result) {
    return fail(result.failure, now);
  }
  const { data } = result;
  if (data.month !== entry.month || data.through !== entry.through) {
    return fail("period_mismatch", now);
  }
  try {
    // Use the existing month writer, including its archive, CAS and per-month
    // lock, inside this transaction. A late cancelled step cannot publish.
    await createThsHistoryRepository(tx).save(
      job.ownerId,
      data,
      claimInfo.started,
      entry.stored?.revision ?? null
    );
  } catch (error) {
    if (error instanceof ThsHistoryConflict) {
      return fail("changed", now);
    }
    throw error;
  }
  const completed = job.completed + 1;
  return {
    completed,
    status: completed === entries.length ? "completed" : "waiting",
    tries: 0,
    attempt: null,
    nextAt: new Date(now.getTime() + cooldown),
  } as const;
}
async function finish(
  tx: Tx,
  owner: string,
  work: Claim,
  result: Result,
  now: Date
) {
  const key = and(
    eq(jobs.ownerId, owner),
    eq(jobs.id, work.id),
    eq(jobs.status, "running"),
    eq(jobs.attempt, work.attempt)
  );
  const [job] = await tx.select().from(jobs).where(key).for("update");
  if (!job || job.nextAt <= now) {
    return null;
  }
  const changes = await publish(tx, job, work, result, now);
  const [saved] = await tx.update(jobs).set(changes).where(key).returning();
  if (!saved) {
    throw new Error("Lost history sync claim");
  }
  return external(saved);
}
export function historySyncRepository(db: Db, ownerId = "local") {
  if (!ownerId.trim()) {
    throw new Error("History sync requires an owner");
  }
  return {
    async read() {
      const [row] = await db
        .select()
        .from(jobs)
        .where(eq(jobs.ownerId, ownerId));
      return row ? external(row) : null;
    },
    start: (input: StartHistorySync, now: Date) =>
      db.transaction((tx) => start(tx, ownerId, input, now)),
    async stop(id: string) {
      const [row] = await db
        .update(jobs)
        .set({ status: "stopped", attempt: null })
        .where(
          and(
            eq(jobs.ownerId, ownerId),
            eq(jobs.id, historyStepSchema.shape.id.parse(id)),
            inArray(jobs.status, ["waiting", "running"])
          )
        )
        .returning();
      return row ? external(row) : null;
    },
    async ready(now: Date) {
      const [row] = await db
        .select({ id: jobs.id })
        .from(jobs)
        .where(due(ownerId, now));
      return row?.id ?? null;
    },
    claim: (id: string, now: Date) =>
      db.transaction((tx) => claim(tx, ownerId, id, now)),
    finish: (work: Claim, result: Result, now: Date) =>
      db.transaction((tx) => finish(tx, ownerId, work, result, now)),
  };
}
