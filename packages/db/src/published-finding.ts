import type { Mandate } from "@milo/contracts";
import {
  type BuildQueryResult,
  desc,
  type ExtractTablesWithRelations,
  sql,
} from "drizzle-orm";
import {
  decisionContext,
  decisionContextSelection,
} from "./decision-context.js";
import { toIssuerThesis } from "./issuer-thesis.js";
import type * as schema from "./schema.js";
import { filingDecisions, mandateFindings } from "./schema.js";

// A same-day correction can have a lexicographically smaller accession.
// The inbox has a separate, collection-first order across mandates.
export const publicationOrder = [
  desc(mandateFindings.filedOn),
  sql`${mandateFindings.collectedAt} desc nulls last`,
  desc(mandateFindings.accession),
];

export const findingSelection = {
  columns: { evidence: true, followUpSummary: true, questionAtReview: true },
  with: {
    priorDecision: decisionContextSelection,
    thesisAtReview: true,
    decisions: {
      columns: decisionContextSelection.columns,
      orderBy: desc(filingDecisions.sequence),
      limit: 1,
    },
  },
} as const;

type Tables = ExtractTablesWithRelations<typeof schema>;
type FindingRow = BuildQueryResult<
  Tables,
  Tables["mandateFindings"],
  typeof findingSelection
>;

export function publishedFinding(row: FindingRow): Mandate["findings"][number] {
  const [latest] = row.decisions;
  return {
    ...row.evidence,
    questionAtReview: row.questionAtReview,
    thesisAtReview: row.thesisAtReview
      ? toIssuerThesis(row.thesisAtReview)
      : null,
    priorDecision: decisionContext(row.priorDecision),
    followUpSummary: row.followUpSummary,
    latestDecision: latest
      ? { ...latest, createdAt: latest.createdAt.toISOString() }
      : null,
  };
}
