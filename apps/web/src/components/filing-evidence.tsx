import { type Mandate, watchLabels } from "@milo/contracts";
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
      <FilingThesis thesis={filing.thesisAtReview} />
      {filing.watch ? (
        <div className="border-border mb-4 border-b pb-3">
          <p className="mb-1 text-sm font-semibold">
            {watchLabels[filing.watch.metric]} ·{" "}
            {
              {
                triggered: "同比下降，建议复查",
                unknown: "缺少可比数据",
                clear: "同比未下降，本期未触发",
              }[filing.watch.outcome]
            }
          </p>
          <FilingSummary
            filing={filing}
            question="同比"
            text={filing.watch.evidence}
          />
        </div>
      ) : null}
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
