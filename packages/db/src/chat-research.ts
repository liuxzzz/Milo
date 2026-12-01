import type { ChatFiling, FilingDecision, IssuerKey } from "@milo/contracts";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import { readDecisionContext } from "./decision-context.js";
import { recordFilingDecision } from "./filing-decisions.js";
import { readChatFiling } from "./filing-inbox.js";
import type { createDatabase } from "./index.js";
import {
  IssuerThesisConflictError,
  readIssuerThesis,
  saveIssuerThesis,
  toIssuerThesis,
} from "./issuer-thesis.js";
import {
  chatResearchDrafts as drafts,
  mandateFindings as findings,
  issuerThesisRevisions as revisions,
} from "./schema.js";

type Database = ReturnType<typeof createDatabase>["db"];
interface Proposal {
  assessment?: FilingDecision["assessment"] | undefined;
  filing?: ChatFiling | undefined;
  id: string;
  issuer: IssuerKey;
  rationale: string;
  reviewQuestion?: string | undefined;
}

export function readResearchDraft(db: Pick<Database, "query">, id: string) {
  return db.query.chatResearchDrafts.findFirst({ where: eq(drafts.id, id) });
}

function matchesDraft(
  existing: typeof drafts.$inferSelect | undefined,
  proposal: Proposal
) {
  return (
    existing?.issuerId === proposal.issuer.issuerId &&
    existing.source === proposal.issuer.source &&
    existing.rationale === proposal.rationale &&
    existing.assessment === (proposal.assessment ?? null) &&
    existing.filing?.mandateId === proposal.filing?.mandateId &&
    existing.filing?.accession === proposal.filing?.accession
  );
}

export function prepareResearchDraft(db: Database, proposal: Proposal) {
  return db.transaction(async (tx) => {
    const { issuer, id, rationale, assessment } = proposal;
    const reference =
      proposal.filing && (await readChatFiling(tx, proposal.filing));
    if (
      proposal.filing &&
      (!reference ||
        reference.source !== issuer.source ||
        reference.issuerId !== issuer.issuerId)
    ) {
      throw new Error("Filing does not match issuer");
    }
    if (assessment && !reference) {
      throw new Error("A filing judgment requires its source");
    }
    const current = await readIssuerThesis(tx, issuer);
    const prior =
      reference && (await readDecisionContext(tx, reference.mandateId));
    const [saved] = await tx
      .insert(drafts)
      .values({
        id,
        ...issuer,
        rationale,
        reviewQuestion:
          proposal.reviewQuestion ??
          (assessment ? prior?.followUpQuestion : current?.reviewQuestion) ??
          "",
        expectedRevision: current?.revision ?? 0,
        filing: proposal.filing ?? null,
        assessment: assessment ?? null,
        priorDecisionId: prior?.decisionId ?? null,
      })
      .onConflictDoNothing()
      .returning();
    if (saved) {
      return saved;
    }
    const existing = await readResearchDraft(tx, id);
    if (!matchesDraft(existing, proposal)) {
      throw new IssuerThesisConflictError(
        "这条消息已有不同的草稿，请重新发送。"
      );
    }
    return existing;
  });
}

export function resolveResearchDraft(
  db: Database,
  id: string,
  confirm: boolean
) {
  return db.transaction(async (tx) => {
    const [draft] = await tx
      .select()
      .from(drafts)
      .where(eq(drafts.id, id))
      .for("update");
    if (draft?.status !== "pending") {
      return draft;
    }
    if (confirm) {
      if (draft.assessment && draft.filing) {
        const decision = await recordFilingDecision(
          tx,
          draft.filing.mandateId,
          draft.filing.accession,
          {
            requestId: id,
            assessment: draft.assessment,
            note: draft.rationale,
            followUpQuestion: draft.reviewQuestion,
            expectedPriorDecisionId: draft.priorDecisionId,
          }
        );
        if (!decision) {
          throw new Error("Filing missing");
        }
      } else {
        await saveIssuerThesis(tx, draft, {
          requestId: id,
          expectedRevision: draft.expectedRevision,
          rationale: draft.rationale,
          reviewQuestion: draft.reviewQuestion,
        });
      }
    }
    const [updated] = await tx
      .update(drafts)
      .set({ status: confirm ? "saved" : "cancelled" })
      .where(eq(drafts.id, id))
      .returning();
    return updated;
  });
}

// Historical imports and revisions saved before chat drafts have no originating disclosure.
export async function researchHistory(
  db: Database,
  key: IssuerKey,
  before?: number
) {
  const rows = await db
    .select({ revision: revisions, evidence: findings.evidence })
    .from(revisions)
    .leftJoin(drafts, eq(drafts.id, revisions.id))
    .leftJoin(
      findings,
      and(
        eq(findings.mandateId, sql`(${drafts.filing}->>'mandateId')::uuid`),
        eq(findings.accession, sql`${drafts.filing}->>'accession'`)
      )
    )
    .where(
      and(
        eq(revisions.issuerId, key.issuerId),
        eq(revisions.source, key.source),
        before ? lt(revisions.revision, before) : undefined
      )
    )
    .orderBy(desc(revisions.revision))
    .limit(6);
  return {
    entries: rows.slice(0, 5).map((row) => ({
      ...toIssuerThesis(row.revision),
      evidence: row.evidence && {
        title: row.evidence.title,
        url: row.evidence.url,
        filedOn: row.evidence.filedOn,
      },
    })),
    nextCursor: rows.length > 5 ? rows[4]?.revision : null,
  };
}
