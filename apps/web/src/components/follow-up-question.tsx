"use client";

import type { Mandate } from "@milo/contracts";
import {
  type FollowUpGrounding,
  groundFilingFollowUp,
  readComparisonBasis,
  resolveFollowUpMetric,
} from "@milo/domain";
import {
  type ChangeEvent,
  type MouseEvent,
  useCallback,
  useEffect,
  useRef,
} from "react";
import { Button } from "@/components/ui/button";

function preview(grounding: FollowUpGrounding) {
  if (grounding.kind === "clarify") {
    return grounding.message;
  }
  if (grounding.kind === "unchanged") {
    return "";
  }
  const { candidate } = grounding;
  const { bases } = readComparisonBasis(grounding.resolvedQuestion);
  const comparison = bases
    .map((basis) => (basis === "year" ? "同比" : "环比"))
    .join("和");
  const prior = candidate.periods.join("、");
  return `复查时将核对${candidate.label}${comparison ? `的${comparison}变化` : ""}。${prior ? `本次依据的数据期为 ${prior}。` : ""}`;
}

export function FollowUpQuestion({
  id,
  className,
  filing,
  question,
  savedQuestion,
  onChange,
}: {
  id: string;
  className: string;
  filing: Mandate["findings"][number];
  question: string;
  savedQuestion: string;
  onChange: (value: string) => void;
}) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const retained =
    savedQuestion.length > 0 && question.trim() === savedQuestion;
  const grounding = groundFilingFollowUp(retained ? "" : question, filing);
  const tooLong = question.trim().length > 1000;
  const hint = retained
    ? "沿用已确认的复查问题和当时的披露依据。"
    : preview(grounding);
  const message = tooLong ? "请将复查问题缩短至 1000 字符以内。" : hint;
  const validation = tooLong || grounding.kind === "clarify" ? message : "";
  const update = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) => onChange(event.target.value),
    [onChange]
  );
  const selectMetric = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      onChange(event.currentTarget.value);
      textarea.current?.focus();
    },
    [onChange]
  );
  useEffect(() => {
    textarea.current?.setCustomValidity(validation);
  }, [validation]);
  return (
    <>
      <label className="text-sm" htmlFor={`${id}-follow-up`}>
        以后有新披露时，还想核对什么？（可选）
      </label>
      <textarea
        aria-describedby={`${id}-scope ${id}-interpretation`}
        aria-invalid={Boolean(validation)}
        className={className}
        id={`${id}-follow-up`}
        maxLength={1000}
        name="followUpQuestion"
        onChange={update}
        placeholder="例如：产能利用率是否继续上升？"
        ref={textarea}
        rows={2}
        value={question}
      />
      <p
        aria-live="polite"
        className="text-muted-foreground mt-1 text-sm leading-6 empty:hidden"
        id={`${id}-interpretation`}
      >
        {message}
      </p>
      {grounding.kind === "clarify" && grounding.candidates.length > 0 ? (
        <fieldset className="mt-1 flex min-w-0 flex-wrap gap-2">
          <legend className="sr-only">选择复查指标</legend>
          {grounding.candidates.map((candidate) => (
            <Button
              className="min-h-11 max-w-full whitespace-normal"
              key={candidate.metric}
              onClick={selectMetric}
              type="button"
              value={resolveFollowUpMetric(question, candidate)}
              variant="outline"
            >
              {candidate.label}
            </Button>
          ))}
        </fieldset>
      ) : null}
    </>
  );
}
