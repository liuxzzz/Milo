import type {
  FilingDecision,
  ReviewContext,
  StoredFilingEvidence,
} from "@milo/contracts";
import { and, desc, eq } from "drizzle-orm";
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

export async function readDecisionContext(
  db: Pick<ReturnType<typeof createDatabase>["db"], "query">,
  mandateId: string,
  decisionId?: string
) {
  return decisionContext(
    await db.query.filingDecisions.findFirst({
      ...decisionContextSelection,
      where: and(
        eq(filingDecisions.mandateId, mandateId),
        decisionId ? eq(filingDecisions.id, decisionId) : undefined
      ),
      orderBy: desc(filingDecisions.sequence),
    })
  );
}
