import {
  type CreateFilingDecision,
  createFilingDecisionSchema,
  type FilingDecision,
} from "@milo/contracts";
import { and, desc, eq, isNotNull, lt, sql } from "drizzle-orm";
import {
  decisionContext,
  decisionContextSelection,
  readDecisionContext,
} from "./decision-context.js";
import type { createDatabase } from "./index.js";
import { toIssuerThesis } from "./issuer-thesis.js";
import { MandateConflictError } from "./mandate-repository.js";
import { filingDecisions, mandateFindings, mandates } from "./schema.js";

type Database = ReturnType<typeof createDatabase>["db"];

function toDecision(row: typeof filingDecisions.$inferSelect): FilingDecision {
  const { id, assessment, note, followUpQuestion, createdAt } = row;
  return {
    id,
    assessment,
    note,
    followUpQuestion,
    createdAt: createdAt.toISOString(),
  };
}

function replayDecision(
  saved: typeof filingDecisions.$inferSelect | undefined,
  mandateId: string,
  accession: string,
  input: ReturnType<typeof createFilingDecisionSchema.parse>
) {
  if (
    !saved ||
    saved.mandateId !== mandateId ||
    saved.accession !== accession ||
    saved.assessment !== input.assessment ||
    saved.note !== input.note ||
    (input.followUpQuestion !== undefined &&
      saved.followUpQuestion !== input.followUpQuestion)
  ) {
    throw new MandateConflictError("这次判断的提交内容已改变，请重新保存。");
  }
  return toDecision(saved);
}

export function recordFilingDecision(
  db: Pick<Database, "transaction">,
  mandateId: string,
  accession: string,
  input: CreateFilingDecision
) {
  const draft = createFilingDecisionSchema.parse(input);
  const { requestId: id, assessment, note, expectedPriorDecisionId } = draft;
  return db.transaction(async (tx) => {
    // Sequence allocation and publication are serialized for a mandate. A
    // concurrent entry cannot arrive behind an already advanced timeline cursor.
    const [ownerMandate] = await tx
      .select({ id: mandates.id })
      .from(mandates)
      .where(eq(mandates.id, mandateId))
      .for("update");
    if (!ownerMandate) {
      return null;
    }
    const finding = await tx.query.mandateFindings.findFirst({
      where: and(
        eq(mandateFindings.mandateId, mandateId),
        eq(mandateFindings.accession, accession)
      ),
      columns: { accession: true },
    });
    if (!finding) {
      return null;
    }
    const priorRequest = () =>
      tx.query.filingDecisions.findFirst({ where: eq(filingDecisions.id, id) });
    const replay = await priorRequest();
    if (replay) {
      return replayDecision(replay, mandateId, accession, draft);
    }
    const current = await readDecisionContext(tx, mandateId);
    if (
      expectedPriorDecisionId !== undefined &&
      expectedPriorDecisionId !== (current?.decisionId ?? null)
    ) {
      throw new MandateConflictError(
        "这项委托已有新的个人判断。请查看最新判断后再确认。",
        "decision_changed"
      );
    }
    const followUpQuestion =
      draft.followUpQuestion ?? current?.followUpQuestion ?? "";
    const [created] = await tx
      .insert(filingDecisions)
      .values({ id, mandateId, accession, assessment, note, followUpQuestion })
      .onConflictDoNothing()
      .returning();
    if (!created) {
      return replayDecision(await priorRequest(), mandateId, accession, draft);
    }
    // A running check took its research instructions from the previous decision.
    // Revoke only that lease; paused/ended/scheduled mandates keep their state.
    await tx
      .update(mandates)
      .set({
        lease: null,
        leaseExpiresAt: null,
        leasedDecisionId: null,
        nextCheckAt: sql`now()`,
      })
      .where(
        and(
          eq(mandates.id, mandateId),
          eq(mandates.status, "active"),
          isNotNull(mandates.lease)
        )
      );
    return toDecision(created);
  });
}

export async function listFilingDecisions(
  db: Database,
  mandateId: string,
  before: bigint | null,
  pageSize: 5 | 20 = 20
) {
  const mandate = await db.query.mandates.findFirst({
    where: eq(mandates.id, mandateId),
    columns: { id: true },
  });
  if (!mandate) {
    return null;
  }
  const rows = await db.query.filingDecisions.findMany({
    where: and(
      eq(filingDecisions.mandateId, mandateId),
      before === null ? undefined : lt(filingDecisions.sequence, before)
    ),
    with: {
      filing: {
        columns: {
          evidence: true,
          followUpSummary: true,
          questionAtReview: true,
        },
        with: { priorDecision: decisionContextSelection, thesisAtReview: true },
      },
    },
    orderBy: [desc(filingDecisions.sequence)],
    limit: pageSize + 1,
  });
  const page = rows.slice(0, pageSize);
  return {
    entries: page.map((row) => ({
      decision: toDecision(row),
      filing: {
        ...row.filing.evidence,
        questionAtReview: row.filing.questionAtReview,
        thesisAtReview: row.filing.thesisAtReview
          ? toIssuerThesis(row.filing.thesisAtReview)
          : null,
        priorDecision: decisionContext(row.filing.priorDecision),
        followUpSummary: row.filing.followUpSummary,
      },
    })),
    nextCursor: rows.length > pageSize ? String(page.at(-1)?.sequence) : null,
  };
}
