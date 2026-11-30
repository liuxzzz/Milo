import { randomUUID } from "node:crypto";
import {
  type CreateMandate,
  createMandateSchema,
  type FilingFollowUp,
  type FilingSource,
  filingFollowUpSchema,
  type Mandate,
  type MandateAction,
  type ReviewContext,
  type StoredFilingEvidence,
  storedFilingEvidenceSchema,
} from "@milo/contracts";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lte,
  or,
  sql,
} from "drizzle-orm";
import {
  decisionContext,
  decisionContextSelection,
  readDecision,
  readDecisionContext,
  readFollowUpEvidence,
} from "./decision-context.js";
import type { createDatabase } from "./index.js";
import { readInvestmentProfile } from "./investment-profile.js";
import {
  readIssuerThesisIdForPublication,
  toIssuerThesis,
} from "./issuer-thesis.js";
import { filingDecisions, mandateFindings, mandates } from "./schema.js";

type Database = ReturnType<typeof createDatabase>["db"];

export class MandateConflictError extends Error {
  readonly code: string;
  constructor(message: string, code = "mandate_conflict") {
    super(message);
    this.code = code;
  }
}

async function readMandates(
  database: Pick<Database, "query">,
  id?: string
): Promise<Mandate[]> {
  const rows = await database.query.mandates.findMany({
    where: id ? eq(mandates.id, id) : undefined,
    orderBy: [desc(mandates.createdAt), desc(mandates.id)],
    columns: {
      leasedDecisionId: false,
      lease: false,
      leaseExpiresAt: false,
      latestAccession: false,
    },
    with: {
      decisions: {
        ...decisionContextSelection,
        orderBy: [desc(filingDecisions.sequence)],
        limit: 1,
      },
      findings: {
        columns: { evidence: true, followUpSummary: true },
        with: {
          priorDecision: decisionContextSelection,
          thesisAtReview: true,
          decisions: {
            columns: {
              id: true,
              createdAt: true,
              assessment: true,
              note: true,
              followUpQuestion: true,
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
  return rows.map(({ decisions, ...row }) => ({
    ...row,
    reviewContext: decisionContext(decisions[0]),
    cik: row.source === "sec" ? row.issuerId : null,
    checkedAt: row.checkedAt?.toISOString() ?? null,
    nextCheckAt: row.nextCheckAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    findings: row.findings.map(
      ({
        evidence,
        decisions: judgments,
        priorDecision,
        followUpSummary,
        thesisAtReview,
      }) => {
        const [latest] = judgments;
        return {
          ...evidence,
          thesisAtReview: thesisAtReview
            ? toIssuerThesis(thesisAtReview)
            : null,
          priorDecision: decisionContext(priorDecision),
          followUpSummary,
          latestDecision: latest
            ? { ...latest, createdAt: latest.createdAt.toISOString() }
            : null,
        };
      }
    ),
  }));
}

async function readOne(database: Pick<Database, "query">, id: string) {
  const [mandate] = await readMandates(database, id);
  if (!mandate) {
    throw new Error("Mandate disappeared during transaction.");
  }
  return mandate;
}

function belongsToMandate(
  item: StoredFilingEvidence,
  mandate: Pick<Mandate, "source" | "issuerId">
) {
  if ("source" in item) {
    return mandate.source === item.source && mandate.issuerId === "688981";
  }
  const [, , , , issuer, accession] = new URL(item.url).pathname.split("/");
  return (
    mandate.source === "sec" &&
    issuer?.padStart(10, "0") === mandate.issuerId &&
    accession === item.accession.replaceAll("-", "")
  );
}

function followUpMap(
  followUps: readonly FilingFollowUp[],
  evidence: readonly StoredFilingEvidence[]
) {
  const valid = new Set(evidence.map((item) => item.accession));
  const summaries = new Map<string, string>();
  for (const input of followUps) {
    const { accession, summary } = filingFollowUpSchema.parse(input);
    if (!valid.has(accession) || summaries.has(accession)) {
      throw new Error("Unexpected follow-up result for this filing batch.");
    }
    summaries.set(accession, summary);
  }
  return summaries;
}

function publicationContext(
  item: StoredFilingEvidence,
  review: ReviewContext | null,
  summaries: ReadonlyMap<string, string>
) {
  if (!review || item.filedOn <= review.filedOn) {
    return { priorDecisionId: null, followUpSummary: null };
  }
  return {
    priorDecisionId: review.decisionId,
    followUpSummary: review.followUpQuestion
      ? (summaries.get(item.accession) ?? null)
      : null,
  };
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
          saved.source !== fields.source ||
          saved.issuerId !== fields.issuerId ||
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
    claimDue(enabledSources: readonly FilingSource[] = ["sec", "smic"]) {
      return database.transaction(async (tx) => {
        const [claim] = await tx
          .select({
            id: mandates.id,
            source: mandates.source,
            issuerId: mandates.issuerId,
            question: mandates.question,
            cadence: mandates.cadence,
            latestAccession: mandates.latestAccession,
          })
          .from(mandates)
          .where(
            and(
              eq(mandates.status, "active"),
              inArray(mandates.source, [...enabledSources]),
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
        const decision = await readDecision(tx, claim.id);
        const reviewContext = decisionContext(decision);
        const lease = randomUUID();
        await tx
          .update(mandates)
          .set({
            lease,
            leasedDecisionId: reviewContext?.decisionId ?? null,
            leaseExpiresAt: sql`now() + interval '5 minutes'`,
          })
          .where(eq(mandates.id, claim.id));
        const { profile: investmentProfile } = await readInvestmentProfile(tx);
        return {
          ...claim,
          reviewContext,
          priorFilingEvidence: await readFollowUpEvidence(
            tx,
            claim.id,
            decision
          ),
          cik: claim.source === "sec" ? claim.issuerId : null,
          lease,
          investmentProfile,
        };
      });
    },
    completeCheck(
      id: string,
      lease: string,
      findings: readonly StoredFilingEvidence[],
      hasMore = false,
      followUps: readonly FilingFollowUp[] = []
    ) {
      const evidence = findings.map((item) =>
        storedFilingEvidenceSchema.parse(item)
      );
      const summaries = followUpMap(followUps, evidence);
      return database.transaction(async (tx) => {
        // The conditional update takes a lock shared with user state changes.
        // A paused, stopped, or superseded run cannot publish its findings.
        const [mandate] = await tx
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
          .returning({
            issuerId: mandates.issuerId,
            source: mandates.source,
            leasedDecisionId: mandates.leasedDecisionId,
          });
        if (!mandate) {
          return false;
        }
        if (!evidence.every((item) => belongsToMandate(item, mandate))) {
          throw new Error("Filing does not belong to this mandate.");
        }
        if (evidence.length) {
          const review = mandate.leasedDecisionId
            ? await readDecisionContext(tx, id, mandate.leasedDecisionId)
            : null;
          const thesisRevisionId = await readIssuerThesisIdForPublication(tx, {
            source: mandate.source,
            issuerId: mandate.issuerId,
          });
          await tx
            .insert(mandateFindings)
            .values(
              evidence.map((item) => ({
                ...publicationContext(item, review, summaries),
                thesisRevisionId,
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
