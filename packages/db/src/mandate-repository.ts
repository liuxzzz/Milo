import { randomUUID } from "node:crypto";
import {
  type CreateMandate,
  createMandateSchema,
  type FilingEvidence,
  filingEvidenceSchema,
  type Mandate,
  type MandateAction,
} from "@milo/contracts";
import { and, asc, desc, eq, gt, isNull, lte, or, sql } from "drizzle-orm";
import type { createDatabase } from "./index.js";
import { readInvestmentProfile } from "./investment-profile.js";
import { filingDecisions, mandateFindings, mandates } from "./schema.js";

type Database = ReturnType<typeof createDatabase>["db"];

export class MandateConflictError extends Error {}

async function readMandates(
  database: Pick<Database, "query">,
  id?: string
): Promise<Mandate[]> {
  const rows = await database.query.mandates.findMany({
    where: id ? eq(mandates.id, id) : undefined,
    orderBy: [desc(mandates.createdAt), desc(mandates.id)],
    columns: { lease: false, leaseExpiresAt: false, latestAccession: false },
    with: {
      findings: {
        columns: { evidence: true },
        with: {
          decisions: {
            columns: {
              id: true,
              createdAt: true,
              assessment: true,
              note: true,
            },
            orderBy: [desc(filingDecisions.sequence)],
            limit: 1,
          },
        },
        orderBy: [
          desc(mandateFindings.filedOn),
          desc(mandateFindings.accession),
        ],
        limit: 10,
      },
    },
  });
  return rows.map((row) => ({
    ...row,
    checkedAt: row.checkedAt?.toISOString() ?? null,
    nextCheckAt: row.nextCheckAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    findings: row.findings.map(({ evidence, decisions }) => {
      const [latest] = decisions;
      return {
        ...evidence,
        latestDecision: latest
          ? { ...latest, createdAt: latest.createdAt.toISOString() }
          : null,
      };
    }),
  }));
}

async function readOne(database: Pick<Database, "query">, id: string) {
  const [mandate] = await readMandates(database, id);
  if (!mandate) {
    throw new Error("Mandate disappeared during transaction.");
  }
  return mandate;
}

function activeLease(id: string, lease: string) {
  return and(
    eq(mandates.id, id),
    eq(mandates.lease, lease),
    eq(mandates.status, "active"),
    gt(mandates.leaseExpiresAt, sql`now()`)
  );
}

// One installation has a single authenticated owner. The database is private
// to that installation; callers cannot select a different user's workspace.
export function createMandateRepository(database: Database) {
  return {
    list: () => readMandates(database),
    create(input: CreateMandate) {
      const { requestId: id, ...fields } = createMandateSchema.parse(input);
      return database.transaction(async (tx) => {
        await tx
          .insert(mandates)
          .values({ id, ...fields })
          .onConflictDoNothing();
        const saved = await readOne(tx, id);
        if (
          saved.question !== fields.question ||
          saved.cik !== fields.cik ||
          saved.cadence !== fields.cadence
        ) {
          throw new MandateConflictError("这次请求的内容已变更，请重新提交。");
        }
        return saved;
      });
    },
    change(id: string, action: MandateAction) {
      return database.transaction(async (tx) => {
        const [row] = await tx
          .select({ status: mandates.status })
          .from(mandates)
          .where(eq(mandates.id, id))
          .for("update");
        if (!row) {
          return null;
        }
        const status = (
          { pause: "paused", resume: "active", stop: "stopped" } as const
        )[action];
        if (row.status === status) {
          return readOne(tx, id);
        }
        if (row.status === "stopped") {
          throw new MandateConflictError("已结束的委托不能重新启动。");
        }
        await tx
          .update(mandates)
          .set({
            status,
            nextCheckAt: status === "active" ? sql`now()` : null,
            lease: null,
            leaseExpiresAt: null,
          })
          .where(eq(mandates.id, id));
        return readOne(tx, id);
      });
    },
    claimDue() {
      return database.transaction(async (tx) => {
        const [claim] = await tx
          .select({
            id: mandates.id,
            cik: mandates.cik,
            question: mandates.question,
            cadence: mandates.cadence,
            latestAccession: mandates.latestAccession,
          })
          .from(mandates)
          .where(
            and(
              eq(mandates.status, "active"),
              lte(mandates.nextCheckAt, sql`now()`),
              or(
                isNull(mandates.lease),
                lte(mandates.leaseExpiresAt, sql`now()`)
              )
            )
          )
          .orderBy(asc(mandates.nextCheckAt), asc(mandates.id))
          .limit(1)
          .for("update", { skipLocked: true });
        if (!claim) {
          return null;
        }
        const lease = randomUUID();
        await tx
          .update(mandates)
          .set({ lease, leaseExpiresAt: sql`now() + interval '5 minutes'` })
          .where(eq(mandates.id, claim.id));
        const { profile: investmentProfile } = await readInvestmentProfile(tx);
        return { ...claim, lease, investmentProfile };
      });
    },
    completeCheck(
      id: string,
      lease: string,
      findings: readonly FilingEvidence[],
      hasMore = false
    ) {
      const evidence = findings.map((item) => filingEvidenceSchema.parse(item));
      return database.transaction(async (tx) => {
        // The conditional update takes a lock shared with user state changes.
        // A paused, stopped, or superseded run cannot publish its findings.
        const rows = await tx
          .update(mandates)
          .set({
            checkedAt: sql`now()`,
            lastCheckFailed: false,
            lease: null,
            leaseExpiresAt: null,
            nextCheckAt:
              hasMore && evidence.length > 0
                ? sql`now()`
                : sql`now() + case when ${mandates.cadence} = 'daily' then interval '1 day' else interval '7 days' end`,
            ...(evidence.length
              ? { latestAccession: evidence.at(-1)?.accession }
              : {}),
          })
          .where(activeLease(id, lease))
          .returning({ id: mandates.id });
        if (!rows.length) {
          return false;
        }
        if (evidence.length) {
          await tx
            .insert(mandateFindings)
            .values(
              evidence.map((item) => ({
                mandateId: id,
                accession: item.accession,
                filedOn: item.filedOn,
                evidence: item,
              }))
            )
            .onConflictDoNothing();
        }
        return true;
      });
    },
    async failCheck(id: string, lease: string) {
      const rows = await database
        .update(mandates)
        .set({
          lastCheckFailed: true,
          lease: null,
          leaseExpiresAt: null,
          nextCheckAt: sql`now() + interval '15 minutes'`,
        })
        .where(activeLease(id, lease))
        .returning({ id: mandates.id });
      return rows.length > 0;
    },
  };
}
