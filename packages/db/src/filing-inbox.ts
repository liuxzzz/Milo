import type {
  ChatFiling,
  FilingInboxCursor,
  FilingInboxEntry,
  FilingInboxScope,
  SetFilingRead,
} from "@milo/contracts";
import { and, eq, isNull, type SQL, sql } from "drizzle-orm";
import type { createDatabase } from "./index.js";
import { findingSelection, publishedFinding } from "./published-finding.js";
import { mandateFindings as findings } from "./schema.js";

type Database = ReturnType<typeof createDatabase>["db"];
const pageSize = 5;

function readEntries(
  db: Pick<Database, "query">,
  scope: FilingInboxScope,
  before?: SQL,
  limit = pageSize + 1
) {
  return db.query.mandateFindings.findMany({
    columns: {
      ...findingSelection.columns,
      mandateId: true,
      accession: true,
      filedOn: true,
      collectedAt: true,
      isRead: true,
    },
    with: {
      ...findingSelection.with,
      mandate: { columns: { source: true, issuerId: true } },
    },
    where: and(
      scope === "all" ? undefined : eq(findings.isRead, false),
      scope === "unannounced" ? eq(findings.announcedInChat, false) : undefined,
      before
    ),
    orderBy: [
      sql`${findings.collectedAt} desc nulls last`,
      sql`${findings.filedOn} desc nulls last`,
      sql`${findings.mandateId} desc nulls last`,
      sql`${findings.accession} desc nulls last`,
    ],
    limit,
  });
}

async function readPage(
  db: Database,
  scope: FilingInboxScope,
  before: FilingInboxCursor | null
) {
  if (!before) {
    return readEntries(db, scope);
  }
  const { collectedAt, filedOn, mandateId, accession } = before;
  if (collectedAt === null) {
    return readEntries(
      db,
      scope,
      and(
        isNull(findings.collectedAt),
        sql`(${findings.filedOn}, ${findings.mandateId}, ${findings.accession}) < (${filedOn}, ${mandateId}, ${accession})`
      )
    );
  }
  // Separate the indexed ranges so a deep cursor can seek directly to its row.
  // Historical findings have no collection time and follow the dated range.
  const rows = await readEntries(
    db,
    scope,
    sql`
    (${findings.collectedAt}, ${findings.filedOn}, ${findings.mandateId}, ${findings.accession})
    < (${collectedAt}::timestamptz, ${filedOn}, ${mandateId}, ${accession})`
  );
  if (rows.length > pageSize) {
    return rows;
  }
  const history = await readEntries(
    db,
    scope,
    isNull(findings.collectedAt),
    pageSize + 1 - rows.length
  );
  return [...rows, ...history];
}

export async function listFilingInbox(
  db: Database,
  scope: FilingInboxScope,
  before: FilingInboxCursor | null
) {
  const rows = await readPage(db, scope, before);
  const entries: FilingInboxEntry[] = rows.slice(0, pageSize).map((row) => ({
    mandateId: row.mandateId,
    ...row.mandate,
    collectedAt: row.collectedAt?.toISOString() ?? null,
    isRead: row.isRead,
    filing: publishedFinding(row),
  }));
  const last = rows[pageSize - 1];
  const nextCursor: FilingInboxCursor | null =
    rows.length > pageSize && last
      ? {
          collectedAt: last.collectedAt?.toISOString() ?? null,
          filedOn: last.filedOn,
          mandateId: last.mandateId,
          accession: last.accession,
        }
      : null;
  return { entries, nextCursor };
}

export async function setFilingRead(db: Database, input: SetFilingRead) {
  const [saved] = await db
    .update(findings)
    .set({ isRead: input.isRead })
    .where(
      and(
        eq(findings.mandateId, input.mandateId),
        eq(findings.accession, input.accession)
      )
    )
    .returning({ mandateId: findings.mandateId });
  return saved ? { ...input } : null;
}

export async function acknowledgeFilingAnnouncement(
  db: Database,
  ref: ChatFiling
) {
  const [row] = await db
    .update(findings)
    .set({ announcedInChat: true })
    .where(
      and(
        eq(findings.mandateId, ref.mandateId),
        eq(findings.accession, ref.accession)
      )
    )
    .returning({ mandateId: findings.mandateId });
  return row ? { ...ref, announced: true } : null;
}

export async function readChatFiling(
  db: Pick<Database, "query">,
  ref: ChatFiling
) {
  const [row] = await readEntries(
    db,
    "all",
    and(
      eq(findings.mandateId, ref.mandateId),
      eq(findings.accession, ref.accession)
    ),
    1
  );
  return row ? { ...ref, ...row.mandate, filing: publishedFinding(row) } : null;
}
