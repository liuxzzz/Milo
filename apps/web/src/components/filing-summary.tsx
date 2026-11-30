import type { StoredFilingEvidence } from "@milo/contracts";
import type { ReactNode } from "react";

const pageCitation = /公告[ \t]*第[ \t]*(?<page>[1-9]\d*)[ \t]*页/gu;

function linkCitations(text: string, filing: StoredFilingEvidence) {
  if (!("source" in filing) || filing.source !== "smic") {
    return text;
  }
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const match of text.matchAll(pageCitation)) {
    const [citation, page] = match;
    parts.push(
      text.slice(cursor, match.index),
      <a
        aria-label={`${citation}，${filing.title}原文（PDF，新标签页）`}
        className="focus-visible:outline-ring rounded-sm whitespace-nowrap underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2"
        href={`${filing.url}#page=${page}`}
        key={match.index}
        referrerPolicy="no-referrer"
        rel="noreferrer"
        target="_blank"
      >
        {citation}
      </a>
    );
    cursor = match.index + citation.length;
  }
  parts.push(text.slice(cursor));
  return parts;
}

export function FilingSummary({
  filing,
  text,
}: {
  filing: StoredFilingEvidence;
  text: string;
}) {
  return (
    <p className="text-sm leading-6 wrap-anywhere whitespace-pre-wrap">
      {linkCitations(text, filing)}
    </p>
  );
}
