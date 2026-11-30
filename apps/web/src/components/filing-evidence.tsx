import type { Mandate } from "@milo/contracts";
import { ExternalLink } from "lucide-react";
import {
  DecisionText,
  FilingDecisions,
  FollowUpReview,
  filingPublisher,
} from "@/components/filing-decisions";
import { FilingQuestion, FilingSummary } from "@/components/filing-summary";
import { FilingThesis } from "@/components/thesis-text";

export function FilingEvidence({
  filing,
  mandate,
}: {
  filing: Mandate["findings"][number];
  mandate?: Mandate | undefined;
}) {
  const existingDecision = filing.latestDecision && (
    <DecisionText decision={filing.latestDecision} />
  );
  return (
    <>
      <FilingQuestion question={filing.questionAtReview} />
      <FilingSummary
        filing={filing}
        question={filing.questionAtReview ?? ""}
        text={filing.summary}
      />
      <a
        className="inline-flex min-h-11 items-center gap-1.5 text-sm underline underline-offset-4"
        href={filing.url}
        referrerPolicy="no-referrer"
        rel="noreferrer"
        target="_blank"
      >
        查看{filingPublisher(filing)}原文
        <ExternalLink aria-hidden="true" className="size-3.5" />
      </a>
      <FilingThesis thesis={filing.thesisAtReview} />
      <FollowUpReview filing={filing} />
      {mandate ? (
        <FilingDecisions
          filing={filing}
          mandateId={mandate.id}
          reviewContext={mandate.reviewContext}
          status={mandate.status}
        />
      ) : (
        existingDecision
      )}
    </>
  );
}
