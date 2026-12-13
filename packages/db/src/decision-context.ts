import type {
  FilingDecision,
  ReviewContext,
  StoredFilingEvidence,
} from "@milo/contracts";
import { and, asc, desc, eq, gt, lt, lte, ne, sql } from "drizzle-orm";
import type { createDatabase } from "./index.js";
import { filingDecisions } from "./schema.js";

export const decisionContextSelection = {
  columns: {
    id: true,
    createdAt: true,
    assessment: true,
    note: true,
    followUpQuestion: true,
  },
  with: { filing: { columns: { evidence: true } } },
} as const;

type ContextRow = Omit<FilingDecision, "createdAt"> & {
  createdAt: Date;
  filing: { evidence: StoredFilingEvidence };
};

export function decisionContext(
  row: ContextRow | null | undefined
): ReviewContext | null {
  if (!row) {
    return null;
  }
  const { accession, filedOn, title, url } = row.filing.evidence;
  return {
    decisionId: row.id,
    createdAt: row.createdAt.toISOString(),
    assessment: row.assessment,
    note: row.note,
    followUpQuestion: row.followUpQuestion,
    accession,
    filedOn,
    title,
    url,
  };
}

type DecisionDatabase = ReturnType<typeof createDatabase>["db"];

export function readDecision(
  db: Pick<DecisionDatabase, "query">,
  mandateId: string,
  decisionId?: string
) {
  return db.query.filingDecisions.findFirst({
    ...decisionContextSelection,
    columns: { ...decisionContextSelection.columns, sequence: true },
    where: and(
      eq(filingDecisions.mandateId, mandateId),
      decisionId ? eq(filingDecisions.id, decisionId) : undefined
    ),
    orderBy: desc(filingDecisions.sequence),
  });
}

export async function readFollowUpEvidence(
  db: Pick<DecisionDatabase, "query" | "select">,
  mandateId: string,
  decision: { sequence: bigint; followUpQuestion: string } | undefined
) {
  if (!decision?.followUpQuestion) {
    return null;
  }
  // Notes can carry a question across filings. Its reference stays with the first
  // decision in this uninterrupted run of identical questions on the mandate.
  const withinMandate = eq(filingDecisions.mandateId, mandateId);
  const lastDifferent = db
    .select({ sequence: filingDecisions.sequence })
    .from(filingDecisions)
    .where(
      and(
        withinMandate,
        lt(filingDecisions.sequence, decision.sequence),
        ne(filingDecisions.followUpQuestion, decision.followUpQuestion)
      )
    )
    .orderBy(desc(filingDecisions.sequence))
    .limit(1);
  const origin = await db.query.filingDecisions.findFirst({
    columns: { id: true },
    with: { filing: { columns: { evidence: true, followUpSummary: true } } },
    where: and(
      withinMandate,
      lte(filingDecisions.sequence, decision.sequence),
      gt(filingDecisions.sequence, sql`coalesce((${lastDifferent}), 0)`)
    ),
    orderBy: asc(filingDecisions.sequence),
  });
  return origin
    ? {
        summary: origin.filing.evidence.summary,
        ...(origin.filing.evidence.watch && {
          watch: origin.filing.evidence.watch,
        }),
        followUpSummary: origin.filing.followUpSummary,
      }
    : null;
}

export async function readDecisionContext(
  db: Pick<DecisionDatabase, "query">,
  mandateId: string,
  decisionId?: string
) {
  return decisionContext(await readDecision(db, mandateId, decisionId));
}
