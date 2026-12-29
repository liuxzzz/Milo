import { randomUUID } from "node:crypto";
import {
  type CreateMandate,
  createMandateSchema,
  type FilingFollowUp,
  type FilingSource,
  filingFollowUpSchema,
  filingPreferences,
  type Mandate,
  type MandateAction,
  type ReviewContext,
  type ReviseMandateQuestion,
  retryMandateCheckSchema,
  reviseMandateQuestionSchema,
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
  saveIssuerThesis,
} from "./issuer-thesis.js";
import {
  findingSelection,
  publicationOrder,
  publishedFinding,
} from "./published-finding.js";
import {
  filingDecisions,
  issuerThesisRevisions,
  mandateFindings,
  mandateQuestionRevisions,
  mandates,
} from "./schema.js";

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
    extras: {
      retryState: sql<NonNullable<Mandate["retryState"]> | null>`case
        when ${mandates.status} <> 'active' or not ${mandates.lastCheckFailed} then null
        when ${mandates.lease} is not null and ${mandates.leaseExpiresAt} > statement_timestamp() then 'checking'
        when ${mandates.nextCheckAt} > statement_timestamp() then 'scheduled'
        when ${mandates.nextCheckAt} is not null then 'queued'
      end`.as("retry_state"),
      // JS Date drops PostgreSQL microseconds. Keep the exact failed schedule
      // for the compare-and-set request, even on an existing installation.
      failedSchedule: sql<
        string | null
      >`case when ${mandates.lastCheckFailed} then
        to_char(${mandates.nextCheckAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      end`.as("failed_schedule"),
    },
    with: {
      decisions: {
        ...decisionContextSelection,
        orderBy: [desc(filingDecisions.sequence)],
        limit: 1,
      },
      findings: {
        ...findingSelection,
        orderBy: publicationOrder,
        limit: 10,
      },
    },
  });
  return rows.map(({ decisions, failedSchedule, ...row }) => ({
    ...row,
    reviewContext: decisionContext(decisions[0]),
    cik: row.source === "sec" ? row.issuerId : null,
    checkedAt: row.checkedAt?.toISOString() ?? null,
    nextCheckAt: failedSchedule ?? row.nextCheckAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    findings: row.findings.map(publishedFinding),
  }));
}

async function readOne(database: Pick<Database, "query">, id: string) {
  const [mandate] = await readMandates(database, id);
  if (!mandate) {
    throw new Error("Mandate disappeared during transaction.");
  }
  return mandate;
}

export async function changeMandateStatus(
  tx: Pick<Database, "select" | "update">,
  id: string,
  action: MandateAction
) {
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
    return status;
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
  return status;
}

function assertQuestionChange(
  row: { status: Mandate["status"]; revision: number; question: string },
  draft: ReviseMandateQuestion
) {
  if (row.status === "stopped") {
    throw new MandateConflictError(
      "已结束的委托不能修改跟踪问题。",
      "mandate_stopped"
    );
  }
  if (row.revision !== draft.expectedQuestionRevision) {
    throw new MandateConflictError(
      "跟踪问题已被修改，请查看最新版本后再保存。",
      "question_changed"
    );
  }
  if (row.question === draft.question) {
    throw new MandateConflictError("修改后的问题与当前问题相同。");
  }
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
      const {
        requestId: id,
        initialRationale,
        watchMetric,
        ...fields
      } = createMandateSchema.parse(input);
      return database.transaction(async (tx) => {
        const [inserted] = await tx
          .insert(mandates)
          .values({ id, ...fields, watchMetric: watchMetric ?? null })
          .onConflictDoNothing()
          .returning({ id: mandates.id });
        if (inserted && initialRationale) {
          // The first thesis is an explicit owner edit. Never overwrite another device's revision.
          await saveIssuerThesis(tx, fields, {
            requestId: id,
            expectedRevision: 0,
            rationale: initialRationale,
            reviewQuestion: "",
          });
        }
        if (!inserted) {
          const prior = await tx.query.issuerThesisRevisions.findFirst({
            where: eq(issuerThesisRevisions.id, id),
          });
          if (prior?.rationale !== initialRationale) {
            throw new MandateConflictError(
              "这次提交的持有理由已变更，请重新提交。"
            );
          }
        }
        const initial = await tx.query.mandateQuestionRevisions.findFirst({
          columns: { question: true },
          where: and(
            eq(mandateQuestionRevisions.mandateId, id),
            eq(mandateQuestionRevisions.revision, 1)
          ),
        });
        const saved = await readOne(tx, id);
        if (
          initial?.question !== fields.question ||
          saved.watchMetric !== (watchMetric ?? null) ||
          saved.source !== fields.source ||
          saved.issuerId !== fields.issuerId ||
          saved.cadence !== fields.cadence
        ) {
          throw new MandateConflictError("这次请求的内容已变更，请重新提交。");
        }
        return saved;
      });
    },
    reviseQuestion(id: string, input: ReviseMandateQuestion) {
      const draft = reviseMandateQuestionSchema.parse(input);
      return database.transaction(async (tx) => {
        const [row] = await tx
          .select({
            question: mandates.question,
            revision: mandates.questionRevision,
            status: mandates.status,
          })
          .from(mandates)
          .where(eq(mandates.id, id))
          .for("update");
        if (!row) {
          return null;
        }
        const revision = draft.expectedQuestionRevision + 1;
        const previous = await tx.query.mandateQuestionRevisions.findFirst({
          where: eq(mandateQuestionRevisions.requestId, draft.requestId),
        });
        if (previous) {
          if (
            previous.mandateId !== id ||
            previous.revision !== revision ||
            previous.question !== draft.question
          ) {
            throw new MandateConflictError(
              "这个请求已用于其他修改，请重新提交。"
            );
          }
          return readOne(tx, id);
        }
        assertQuestionChange(row, draft);
        const [recorded] = await tx
          .insert(mandateQuestionRevisions)
          .values({
            requestId: draft.requestId,
            mandateId: id,
            revision,
            question: draft.question,
          })
          .onConflictDoNothing()
          .returning({ revision: mandateQuestionRevisions.revision });
        if (!recorded) {
          throw new MandateConflictError(
            "这个请求已用于其他修改，请重新提交。"
          );
        }
        // Claims are only taken once due. Clearing the old lease leaves that job due,
        // while a paused or future-scheduled mandate retains its existing schedule.
        await tx
          .update(mandates)
          .set({
            question: draft.question,
            questionRevision: revision,
            lease: null,
            leaseExpiresAt: null,
            leasedDecisionId: null,
          })
          .where(eq(mandates.id, id));
        return readOne(tx, id);
      });
    },
    change(id: string, action: MandateAction) {
      return database.transaction(async (tx) => {
        const status = await changeMandateStatus(tx, id, action);
        return status ? readOne(tx, id) : null;
      });
    },
    retryCheck(
      id: string,
      expectedNextCheckAt: string,
      enabledSources: readonly FilingSource[]
    ) {
      const expected =
        retryMandateCheckSchema.shape.expectedNextCheckAt.parse(
          expectedNextCheckAt
        );
      return database.transaction(async (tx) => {
        const [row] = await tx
          .select({ status: mandates.status, source: mandates.source })
          .from(mandates)
          .where(eq(mandates.id, id))
          .for("update");
        if (!row) {
          return null;
        }
        if (row.status !== "active") {
          throw new MandateConflictError(
            "只有已启用的委托可以重试。",
            "mandate_inactive"
          );
        }
        if (!enabledSources.includes(row.source)) {
          throw new MandateConflictError(
            "请先在主机上配置这项委托的披露来源。",
            "source_unavailable"
          );
        }
        await tx
          .update(mandates)
          .set({ nextCheckAt: sql`statement_timestamp()` })
          .where(
            and(
              eq(mandates.id, id),
              eq(mandates.lastCheckFailed, true),
              sql`${mandates.nextCheckAt} = ${expected}::timestamptz`,
              gt(mandates.nextCheckAt, sql`statement_timestamp()`),
              or(
                isNull(mandates.lease),
                lte(mandates.leaseExpiresAt, sql`statement_timestamp()`)
              )
            )
          );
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
            watchMetric: mandates.watchMetric,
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
          investmentProfile: filingPreferences(investmentProfile),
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
            question: mandates.question,
            issuerId: mandates.issuerId,
            source: mandates.source,
            leasedDecisionId: mandates.leasedDecisionId,
            watchMetric: mandates.watchMetric,
          });
        if (!mandate) {
          return false;
        }
        if (
          !evidence.every(
            (item) =>
              belongsToMandate(item, mandate) &&
              (item.watch?.metric ?? null) === mandate.watchMetric
          )
        ) {
          throw new Error("Filing does not belong to this mandate.");
        }
        let newCount = 0;
        if (evidence.length) {
          const review = mandate.leasedDecisionId
            ? await readDecisionContext(tx, id, mandate.leasedDecisionId)
            : null;
          const thesisRevisionId = await readIssuerThesisIdForPublication(tx, {
            source: mandate.source,
            issuerId: mandate.issuerId,
          });
          const inserted = await tx
            .insert(mandateFindings)
            .values(
              evidence.map((item) => ({
                ...publicationContext(item, review, summaries),
                thesisRevisionId,
                questionAtReview: mandate.question,
                mandateId: id,
                accession: item.accession,
                filedOn: item.filedOn,
                evidence: item,
              }))
            )
            .onConflictDoNothing()
            .returning({ accession: mandateFindings.accession });
          newCount = inserted.length;
        }
        await tx
          .update(mandates)
          .set({ lastCheckNewCount: newCount })
          .where(eq(mandates.id, id));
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
