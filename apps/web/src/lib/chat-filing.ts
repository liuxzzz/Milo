import {
  type ChatFiling,
  type FilingInboxEntry,
  filingCitations,
  watchLabels,
} from "@milo/contracts";
import { issuerName } from "@milo/domain";

export function sameFiling(left: ChatFiling | undefined, right: ChatFiling) {
  return (
    left?.mandateId === right.mandateId && left.accession === right.accession
  );
}

// Escape source text before adding the links validated by the financial evidence parser.
function plain(text: string) {
  return text.replace(/[\\`*_{}[\]()#+!<>|]/gu, "\\$&");
}

export function filingAnnouncement(entry: FilingInboxEntry) {
  const { filing } = entry;
  const { watch } = filing;
  const condition =
    watch &&
    watchLabels[watch.metric] +
      {
        triggered: "同比下降，已列为优先复查。",
        unknown: "缺少同比数据，需要核对。",
        clear: "同比未下降。",
      }[watch.outcome];
  const text = [condition, watch?.evidence, filing.summary]
    .filter(Boolean)
    .join("\n");
  const summary = filingCitations(text.slice(0, 3500), filing)
    .map((part) =>
      typeof part === "string"
        ? plain(part)
        : `[${plain(part.label)}](<${part.href}>)`
    )
    .join("");
  const question =
    filing.questionAtReview &&
    `你委托我跟踪的是「${plain(filing.questionAtReview)}」。`;
  return [
    `${issuerName(entry)}有一份委托更新。`,
    question,
    summary + (text.length > 3500 ? "…" : ""),
    `[${plain(filing.title)}](<${filing.url}>) · ${filing.filedOn}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}
