import {
  type HoldingFilingQuery,
  type HoldingFilingRecords,
  holdingFilingPageSize,
  type IssuerKey,
} from "@milo/contracts";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import type { createDatabase } from "./index.js";
import { readIssuerThesis } from "./issuer-thesis.js";
import {
  findingSelection,
  publicationOrder,
  publishedFinding,
} from "./published-finding.js";
import { ledgerImports, mandateFindings, mandates } from "./schema.js";

type Database = ReturnType<typeof createDatabase>["db"];
type Read = Pick<Database, "query" | "select">;
const findingColumns = {
  ...findingSelection.columns,
  accession: true,
  filedOn: true,
} as const;
const order = [desc(mandates.createdAt), desc(mandates.id)];

function sameIssuer(a: IssuerKey, b: { issuerId: string; source: string }) {
  return a.issuerId === b.issuerId && a.source === b.source;
}

// Load counts without copying the questions, judgments and reports for
// every company. A pending item is an active mandate's latest undecided report.
async function directory(db: Read, issuers: IssuerKey[]) {
  if (!issuers.length) {
    return [];
  }
  const rows = await db.query.mandates.findMany({
    where: or(
      ...issuers.map((k) =>
        and(eq(mandates.source, k.source), eq(mandates.issuerId, k.issuerId))
      )
    ),
    columns: { id: true, source: true, issuerId: true, status: true },
    orderBy: order,
    with: {
      findings: {
        columns: { filedOn: true },
        orderBy: publicationOrder,
        limit: 1,
        with: { decisions: { columns: { id: true }, limit: 1 } },
      },
    },
  });
  return issuers.map((issuer) => {
    const own = rows.filter((row) => sameIssuer(issuer, row));
    const summary: HoldingFilingRecords["summaries"][number] = {
      issuer,
      active: 0,
      paused: 0,
      stopped: 0,
      latestOn: null,
      pending: 0,
    };
    for (const {
      status,
      findings: [latest],
    } of own) {
      summary[status] += 1;
      if (!latest) {
        continue;
      }
      if (!summary.latestOn || summary.latestOn < latest.filedOn) {
        summary.latestOn = latest.filedOn;
      }
      if (status === "active" && !latest.decisions.length) {
        summary.pending += 1;
      }
    }
    return { summary, ids: own.map((r) => r.id) };
  });
}

function checkedFinding(
  row: Parameters<typeof publishedFinding>[0] & {
    accession: string;
    filedOn: string;
  }
) {
  if (
    row.accession !== row.evidence.accession ||
    row.filedOn !== row.evidence.filedOn
  ) {
    throw new Error("Stored finding does not match its publication key");
  }
  return publishedFinding(row);
}

async function records(db: Read, ids: string[]) {
  if (!ids.length) {
    return [];
  }
  const rows = await db.query.mandates.findMany({
    where: inArray(mandates.id, ids),
    columns: {
      id: true,
      question: true,
      cadence: true,
      status: true,
      checkedAt: true,
      lastCheckFailed: true,
    },
    orderBy: order,
    with: {
      findings: {
        ...findingSelection,
        columns: findingColumns,
        orderBy: publicationOrder,
        limit: 1,
      },
    },
  });
  return rows.map(({ checkedAt, findings: [latest], ...row }) => ({
    ...row,
    checkedAt: checkedAt?.toISOString() ?? null,
    finding: latest ? checkedFinding(latest) : null,
  }));
}

function pageOffset(offset: number) {
  return (
    Number.isSafeInteger(offset) &&
    offset >= 0 &&
    offset % holdingFilingPageSize === 0
  );
}

async function archivePage(
  db: Read,
  ids: string[],
  page: number,
  { number, offset }: NonNullable<HoldingFilingQuery["archive"]>
): Promise<HoldingFilingRecords["archive"]> {
  // Numbers are absolute within this issuer, but selection is confined to
  // the visible mandate page. No caller-provided mandate ID is trusted.
  if (
    !(pageOffset(page) && pageOffset(offset) && Number.isSafeInteger(number)) ||
    number <= page ||
    number > page + holdingFilingPageSize
  ) {
    return;
  }
  const mandateId = ids[number - 1];
  if (!mandateId) {
    return;
  }
  const where = eq(mandateFindings.mandateId, mandateId);
  // Keep the first accession and total available even for an empty last
  // page. Only the requested page loads evidence, theses and decisions.
  const [header] = await db
    .select({
      first: mandateFindings.accession,
      question: mandates.question,
      total: sql<number>`count(*) over ()`.mapWith(Number),
    })
    .from(mandateFindings)
    .innerJoin(mandates, eq(mandates.id, mandateFindings.mandateId))
    .where(where)
    .orderBy(...publicationOrder)
    .limit(1);
  if (!header) {
    return;
  }
  const rows =
    offset >= header.total
      ? []
      : await db.query.mandateFindings.findMany({
          ...findingSelection,
          columns: { ...findingColumns, collectedAt: true },
          where,
          orderBy: publicationOrder,
          offset,
          limit: holdingFilingPageSize,
        });
  return {
    ...header,
    number,
    mandateId,
    offset,
    entries: rows.map((row) => ({
      finding: checkedFinding(row),
      collectedAt: row.collectedAt?.toISOString() ?? null,
    })),
  };
}

// The single-owner mandate tables and the current local import must be read
// at the same revision, even if the worker publishes while a page is opened.
export function readHoldingFilings(
  db: Pick<Database, "transaction">,
  { importedAt, issuers, selected, offset, archive }: HoldingFilingQuery
): Promise<HoldingFilingRecords | null> {
  return db.transaction(
    async (tx) => {
      const current = await tx.query.ledgerImports.findFirst({
        columns: { importedAt: true, source: true },
        where: eq(ledgerImports.ownerId, "local"),
      });
      if (
        current?.source !== "ths" ||
        current.importedAt.toISOString() !== importedAt
      ) {
        return null;
      }
      const entries = await directory(tx, issuers);
      const summaries = entries.map((e) => e.summary);
      const entry = selected ? entries[selected - 1] : undefined;
      if (!entry) {
        return { summaries };
      }
      const { ids, summary } = entry;
      if (archive) {
        const page = await archivePage(tx, ids, offset, archive);
        return { summaries, head: ids[0], ...(page && { archive: page }) };
      }
      const thesis = await readIssuerThesis(tx, summary.issuer);
      return {
        summaries,
        head: ids[0],
        detail: {
          thesis,
          offset,
          total: ids.length,
          records: await records(
            tx,
            ids.slice(offset, offset + holdingFilingPageSize)
          ),
        },
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" }
  );
}
