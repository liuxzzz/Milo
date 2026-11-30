import {
  type StoredFilingEvidence,
  smicFilingEvidenceSchema,
} from "./mandates.js";

// Keep malformed source lines and arbitrary Markdown links literal, including their page numbers.
const pageCitation =
  /^.*去年同期原文.*|\[[^\]\r\n]*\]\([^\r\n)]*(?:\)|$)|公告[ \t]*第[ \t]*(?<page>[1-9]\d*)[ \t]*页/gmu;
const yearAgoSource =
  /^去年同期原文：\[(?<label>(?<quarter>[1-4])Q(?<year>\d{2}) (?:现金流量表|季度经营业绩表|季度业绩摘要|Shipment and Utilization)，第 (?<page>[1-9]\d*) 页)\]\((?<pdf>https:\/\/[^\s?#"()<>\\]+)#page=\k<page> "(?<accession>[^"\s]+)"\)$/u;

type SmicFiling = Extract<StoredFilingEvidence, { source: "smic" }>;

// The writer escapes parentheses for Markdown; the same PDF can therefore have two URL spellings.
function distinctDocument(candidate: string, current: string) {
  try {
    return (
      decodeURIComponent(new URL(candidate).pathname) !==
      decodeURIComponent(new URL(current).pathname)
    );
  } catch {
    return false;
  }
}

function historicalCitation(line: string, filing: SmicFiling) {
  const match = yearAgoSource.exec(line)?.groups;
  if (!match) {
    return null;
  }
  const { label, year, quarter, page, pdf, accession } = match;
  const report = smicFilingEvidenceSchema.shape;
  const documentUrl = report.url.safeParse(pdf);
  const sourceId = report.accession.safeParse(accession);
  const historicalYear = 2000 + Number(year);
  if (
    !(
      label &&
      documentUrl.success &&
      sourceId.success &&
      sourceId.data.startsWith(`smic-${historicalYear}q${quarter}-`) &&
      filing.accession.startsWith(`smic-${historicalYear + 1}q${quarter}-`) &&
      distinctDocument(documentUrl.data, filing.url) &&
      Number.isSafeInteger(Number(page))
    )
  ) {
    return null;
  }
  return {
    label,
    href: `${documentUrl.data}#page=${page}`,
    accession: sourceId.data,
  };
}

interface PdfCitation {
  archivedAccession?: string | undefined;
  href: string;
  label: string;
  offset: number;
}

export function filingCitations(
  text: string,
  filing: StoredFilingEvidence
): (string | PdfCitation)[] {
  if (
    !("source" in filing) ||
    filing.source !== "smic" ||
    !smicFilingEvidenceSchema.shape.url.safeParse(filing.url).success
  ) {
    return [text];
  }
  const parts: (string | PdfCitation)[] = [];
  let cursor = 0;
  for (const match of text.matchAll(pageCitation)) {
    const [line, page] = match;
    const historical = page ? null : historicalCitation(line, filing);
    if (!(page || historical)) {
      continue;
    }
    parts.push(text.slice(cursor, match.index));
    cursor = match.index + line.length;
    if (historical) {
      parts.push("去年同期原文：");
    }
    parts.push({
      offset: match.index,
      label: historical?.label ?? line,
      href: historical?.href ?? `${filing.url}#page=${page}`,
      archivedAccession: historical?.accession,
    });
  }
  parts.push(text.slice(cursor));
  return parts;
}
