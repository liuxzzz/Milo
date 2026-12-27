import { z } from "zod";
import { allocationScopeSchema } from "./allocation.js";
import {
  type IssuerKey,
  issuerKeySchema,
  issuerThesisSchema,
} from "./issuer-thesis.js";
import {
  filingIdentifierSchema,
  mandateFindingSchema,
  mandateSchema,
  smicFilingEvidenceSchema,
} from "./mandates.js";
import type { ReviewScope } from "./trades.js";

export const holdingFilingPageSize = 3;
const count = z.int().nonnegative();
const ordinal = z.int().positive();
const offset = count.multipleOf(holdingFilingPageSize);
const importedAt = z.iso.datetime();
const sameIssuer = (a: IssuerKey, b: IssuerKey) =>
  a.source === b.source && a.issuerId === b.issuerId;

function distinct(keys: IssuerKey[]) {
  return (
    new Set(keys.map((k) => `${k.source}/${k.issuerId}`)).size === keys.length
  );
}

const archivePosition = z.strictObject({
  number: ordinal,
  mandateId: z.uuid(),
  first: filingIdentifierSchema,
  offset,
  total: ordinal,
});
const pageIds = z
  .array(z.uuid())
  .max(holdingFilingPageSize)
  .refine((ids) => new Set(ids).size === ids.length);

// Keep the original mandate page while paging through one mandate's filings.
// Older saved turns have no pageIds and can only refresh the mandate list.
export const holdingFilingsScopeSchema = z
  .strictObject({
    kind: z.literal("holding-filings"),
    importedAt,
    issuers: z.array(issuerKeySchema).max(100).refine(distinct),
    selected: ordinal.optional(),
    origin: allocationScopeSchema.optional(),
    offset,
    head: z.uuid().optional(),
    pageIds: pageIds.optional(),
    archive: archivePosition.optional(),
  })
  .refine(
    (s) =>
      (!s.selected || s.selected <= s.issuers.length) &&
      (s.selected || !(s.head || s.offset)) &&
      (!s.offset || s.head) &&
      (!s.origin ||
        (s.origin.importedAt === s.importedAt &&
          s.origin.selected &&
          s.issuers.length <= 1 &&
          (!s.issuers.length || s.selected === 1)))
  )
  .refine((s) => {
    if (!s.pageIds) {
      return !s.archive;
    }
    if (!s.selected || Boolean(s.head) !== Boolean(s.pageIds.length)) {
      return false;
    }
    if (s.offset ? s.pageIds.includes(s.head ?? "") : s.pageIds[0] !== s.head) {
      return false;
    }
    const a = s.archive;
    return (
      !a ||
      (a.offset < a.total &&
        s.pageIds[a.number - s.offset - 1] === a.mandateId &&
        (s.issuers[s.selected - 1]?.source === "smic") ===
          a.first.startsWith("smic-"))
    );
  });

const company = z
  .strictObject({
    issuer: issuerKeySchema,
    symbols: z
      .array(z.string().regex(/^[A-Z0-9.:-]{1,30}$/u))
      .min(1)
      .max(32)
      .refine((a) => new Set(a).size === a.length),
    count: ordinal,
    active: count,
    paused: count,
    stopped: count,
    pending: count,
    latestOn: z.iso.date().nullable(),
  })
  .refine(
    (c) =>
      c.pending <= c.active &&
      c.count >= c.symbols.length &&
      (!c.pending || c.latestOn)
  );

const record = mandateSchema
  .pick({
    id: true,
    question: true,
    cadence: true,
    status: true,
    checkedAt: true,
    lastCheckFailed: true,
  })
  .extend({
    question: z.string().min(1).max(2000),
    finding: mandateFindingSchema.nullable(),
  })
  .strict();

const detail = z
  .strictObject({
    thesis: issuerThesisSchema.nullable(),
    total: count,
    offset,
    records: z.array(record).max(holdingFilingPageSize),
  })
  .refine(
    (d) =>
      (!d.offset || d.offset < d.total) &&
      d.records.length ===
        Math.min(holdingFilingPageSize, d.total - d.offset) &&
      new Set(d.records.map((r) => r.id)).size === d.records.length
  );

const archivedFinding = z.strictObject({
  collectedAt: importedAt.nullable(),
  finding: mandateFindingSchema,
});
type ArchivedFinding = z.infer<typeof archivedFinding>;

function inPublicationOrder(previous: ArchivedFinding, next: ArchivedFinding) {
  const { filedOn, accession } = previous.finding;
  if (filedOn !== next.finding.filedOn) {
    return filedOn > next.finding.filedOn;
  }
  const prior = previous.collectedAt
    ? Date.parse(previous.collectedAt)
    : Number.NEGATIVE_INFINITY;
  const later = next.collectedAt
    ? Date.parse(next.collectedAt)
    : Number.NEGATIVE_INFINITY;
  return prior === later ? accession > next.finding.accession : prior > later;
}

const archivePage = archivePosition
  .extend({
    question: record.shape.question,
    entries: z.array(archivedFinding).min(1).max(holdingFilingPageSize),
  })
  .refine((a) => {
    const ids = a.entries.map(({ finding }) => finding.accession);
    return (
      a.entries.length ===
        Math.min(holdingFilingPageSize, a.total - a.offset) &&
      new Set(ids).size === ids.length &&
      (a.offset ? !ids.includes(a.first) : ids[0] === a.first) &&
      a.entries.every((entry, i) => {
        const previous = a.entries[i - 1];
        return !previous || inPublicationOrder(previous, entry);
      })
    );
  });

function fromIssuer(
  issuer: IssuerKey,
  doc: { url: string; accession: string }
) {
  if (issuer.source === "smic") {
    return (
      smicFilingEvidenceSchema.shape.accession.safeParse(doc.accession)
        .success &&
      smicFilingEvidenceSchema.shape.url.safeParse(doc.url).success
    );
  }
  if (!URL.canParse(doc.url)) {
    return false;
  }
  const url = new URL(doc.url);
  const [, archive, edgar, data, cik, accession, file] =
    url.pathname.split("/");
  return (
    url.origin === "https://www.sec.gov" &&
    archive === "Archives" &&
    edgar === "edgar" &&
    data === "data" &&
    cik?.padStart(10, "0") === issuer.issuerId &&
    accession === doc.accession.replaceAll("-", "") &&
    Boolean(file)
  );
}

function validRecord(
  issuer: IssuerKey,
  { finding: f }: Pick<z.infer<typeof record>, "finding">
) {
  if (!f) {
    return true;
  }
  return (
    ("source" in f ? f.source : "sec") === issuer.source &&
    fromIssuer(issuer, f) &&
    (!f.priorDecision || fromIssuer(issuer, f.priorDecision)) &&
    (!f.thesisAtReview || sameIssuer(issuer, f.thesisAtReview))
  );
}

export const holdingFilingsSchema = z
  .strictObject({
    importedAt,
    unmatched: count,
    funds: count,
    incomplete: count,
    secConfigured: z.boolean(),
    rank: ordinal.optional(),
    selected: ordinal.optional(),
    items: z.array(company).max(100),
    detail: detail.optional(),
    archive: archivePage.optional(),
  })
  .refine(({ items, selected, detail: d, archive: a, rank }) => {
    if (!distinct(items.map((c) => c.issuer)) || (rank && items.length > 1)) {
      return false;
    }
    if (!selected) {
      return !(d || a || (rank && items.length));
    }
    const item = items[selected - 1];
    if (!item) {
      return false;
    }
    const total = item.active + item.paused + item.stopped;
    if (a) {
      return (
        !d &&
        a.number <= total &&
        (item.issuer.source === "smic") === a.first.startsWith("smic-") &&
        a.entries.every((entry) => validRecord(item.issuer, entry))
      );
    }
    return Boolean(
      d &&
        d.total === total &&
        (!d.thesis || sameIssuer(item.issuer, d.thesis)) &&
        d.records.every((r) => validRecord(item.issuer, r))
    );
  });
export type HoldingFilings = z.infer<typeof holdingFilingsSchema>;

function pageMatches(
  s: z.infer<typeof holdingFilingsScopeSchema>,
  r: HoldingFilings
) {
  if (s.archive || r.archive) {
    const a = s.archive;
    const page = r.archive;
    const issuer = r.selected && r.items[r.selected - 1];
    if (!issuer) {
      return false;
    }
    const total = issuer.active + issuer.paused + issuer.stopped;
    return Boolean(
      a &&
        page &&
        s.pageIds?.length ===
          Math.min(holdingFilingPageSize, total - s.offset) &&
        a.mandateId === page.mandateId &&
        a.number === page.number &&
        a.first === page.first &&
        a.total === page.total &&
        a.offset === page.offset
    );
  }
  const rows = r.detail?.records ?? [];
  return (
    (r.detail?.offset ?? 0) === s.offset &&
    (s.offset ? Boolean(s.head) : rows[0]?.id === s.head) &&
    (!s.pageIds ||
      (s.pageIds.length === rows.length &&
        s.pageIds.every((id, i) => rows[i]?.id === id)))
  );
}

export function localAllocationScope({
  allocation,
  review,
}: {
  allocation?: true | undefined;
  review?: ReviewScope | undefined;
}) {
  return (
    !review ||
    Boolean(allocation) ===
      (review.kind === "allocation" || review.kind === "holding-filings")
  );
}
export function belongsToHoldingFilings(input: {
  review?: ReviewScope | undefined;
  holdingFilings?: HoldingFilings | undefined;
  charts?: unknown;
  calendars?: unknown;
  curves?: unknown;
  timeline?: unknown;
  positionChart?: unknown;
  allocationChart?: unknown;
  draftId?: unknown;
}) {
  const { review: s, holdingFilings: r } = input;
  if (s?.kind !== "holding-filings") {
    return !r;
  }
  if (
    input.charts ||
    input.calendars ||
    input.curves ||
    input.timeline ||
    input.positionChart ||
    input.allocationChart ||
    input.draftId
  ) {
    return false;
  }
  if (!r) {
    return true;
  }
  return (
    r.importedAt === s.importedAt &&
    r.selected === s.selected &&
    r.rank === s.origin?.selected &&
    pageMatches(s, r) &&
    r.items.length === s.issuers.length &&
    r.items.every((item, i) => {
      const expected = s.issuers[i];
      return expected && sameIssuer(item.issuer, expected);
    })
  );
}

// Internal read model. The agent supplies only issuers re-matched against
// the current snapshot. Do not forward private holding lots to the reader.
export interface HoldingFilingQuery {
  archive?: { number: number; offset: number } | undefined;
  importedAt: string;
  issuers: IssuerKey[];
  offset: number;
  selected?: number | undefined;
}

export interface HoldingFilingRecords {
  archive?: HoldingFilings["archive"];
  detail?: HoldingFilings["detail"];
  head?: string | undefined;
  summaries: Omit<HoldingFilings["items"][number], "symbols" | "count">[];
}
