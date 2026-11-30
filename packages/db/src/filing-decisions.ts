import {
  type CreateFilingDecision,
  createFilingDecisionSchema,
  type FilingDecision,
} from "@milo/contracts";
import { and, desc, eq, lt } from "drizzle-orm";
import type { createDatabase } from "./index.js";
import { MandateConflictError } from "./mandate-repository.js";
import { filingDecisions, mandateFindings, mandates } from "./schema.js";

type Database = ReturnType<typeof createDatabase>["db"];
const pageSize = 20;

function toDecision(row: typeof filingDecisions.$inferSelect): FilingDecision {
  const { id, assessment, note, createdAt } = row;
  return { id, assessment, note, createdAt: createdAt.toISOString() };
}

export function recordFilingDecision(
  db: Database,
  mandateId: string,
  accession: string,
  input: CreateFilingDecision
) {
  const {
    requestId: id,
    assessment,
    note,
  } = createFilingDecisionSchema.parse(input);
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
    const [created] = await tx
      .insert(filingDecisions)
      .values({ id, mandateId, accession, assessment, note })
      .onConflictDoNothing()
      .returning();
    if (created) {
      return toDecision(created);
    }
    const saved = await tx.query.filingDecisions.findFirst({
      where: eq(filingDecisions.id, id),
    });
    if (
      !saved ||
      saved.mandateId !== mandateId ||
      saved.accession !== accession ||
      saved.assessment !== assessment ||
      saved.note !== note
    ) {
      throw new MandateConflictError("这次判断的提交内容已改变，请重新保存。");
    }
    return toDecision(saved);
  });
}

export async function listFilingDecisions(
  db: Database,
  mandateId: string,
  before: bigint | null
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
    with: { filing: { columns: { evidence: true } } },
    orderBy: [desc(filingDecisions.sequence)],
    limit: pageSize + 1,
  });
  const page = rows.slice(0, pageSize);
  return {
    entries: page.map((row) => ({
      decision: toDecision(row),
      filing: row.filing.evidence,
    })),
    nextCursor: rows.length > pageSize ? String(page.at(-1)?.sequence) : null,
  };
}
