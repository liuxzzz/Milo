"use client";

import { type Mandate, type MandateAction, watchLabels } from "@milo/contracts";
import { compareReviews, issuerName } from "@milo/domain";
import { type MouseEvent, useCallback, useState } from "react";
import { useFilingDecisions } from "@/components/filing-decision-state";
import { MandateDecisionHistory } from "@/components/filing-decisions";
import { FilingEvidence } from "@/components/filing-evidence";
import type { OpenIssuerThesis } from "@/components/issuer-picker";
import {
  MandateCheckStatus,
  type RetryCheck,
} from "@/components/mandate-check-status";
import {
  MandateQuestionEditor,
  type ReviseQuestion,
} from "@/components/mandate-question-editor";
import { Button } from "@/components/ui/button";

const stateLabels = { active: "已启用", paused: "已暂停", stopped: "已结束" };
const dateFormat = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

interface CardProps {
  busy: boolean;
  error: string | null;
  mandate: Mandate;
  onAction: (id: string, action: MandateAction) => Promise<void>;
  onRetry: RetryCheck;
  onRevise: ReviseQuestion;
  onThesis: OpenIssuerThesis;
  secConfigured: boolean | null;
  submittingRetry: boolean;
}

export function MandateCard({
  busy,
  error,
  mandate,
  onAction,
  onRetry,
  submittingRetry,
  onThesis,
  onRevise,
  secConfigured,
}: CardProps) {
  const { local, reviewContext } = useFilingDecisions(
    mandate.id,
    mandate.reviewContext
  );
  const [confirming, setConfirming] = useState(false);
  const stop = useCallback(
    () => onAction(mandate.id, "stop"),
    [mandate.id, onAction]
  );
  const toggle = useCallback(
    () =>
      onAction(mandate.id, mandate.status === "active" ? "pause" : "resume"),
    [mandate.id, mandate.status, onAction]
  );
  const toggleConfirmation = useCallback(
    () => setConfirming((previous) => !previous),
    []
  );
  const label = issuerName(mandate);
  const viewThesis = useCallback(
    (event: MouseEvent<HTMLButtonElement>) =>
      onThesis(
        { source: mandate.source, issuerId: mandate.issuerId },
        event.currentTarget
      ),
    [onThesis, mandate.source, mandate.issuerId]
  );
  const followUpLabel =
    mandate.status === "active" ? "下次披露还会核对" : "已确认的复查问题";
  return (
    <article className="border-border min-w-0 border-t pt-5">
      <div className="text-muted-foreground flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm">
        <span>{label}</span>
        <span>
          {stateLabels[mandate.status]} ·{" "}
          {mandate.cadence === "weekly" ? "每周" : "每天"}
        </span>
      </div>
      <h2 className="mt-2 text-lg leading-7 font-medium wrap-anywhere whitespace-pre-wrap">
        {mandate.question}
      </h2>
      {mandate.watchMetric ? (
        <p className="text-muted-foreground mt-1 text-sm">
          如果{watchLabels[mandate.watchMetric]}同比下降，优先复查
        </p>
      ) : null}
      <MandateQuestionEditor
        busy={busy}
        mandate={mandate}
        onRevise={onRevise}
      />
      {reviewContext?.followUpQuestion ? (
        <p className="mt-2 text-sm leading-6 wrap-anywhere whitespace-pre-wrap">
          <span className="text-muted-foreground">{followUpLabel}　</span>
          {reviewContext.followUpQuestion}
        </p>
      ) : null}
      <div className="text-muted-foreground mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {mandate.checkedAt !== null && (
          <p>
            上次成功检查　
            <time dateTime={mandate.checkedAt}>
              {dateFormat.format(new Date(mandate.checkedAt))}
            </time>
          </p>
        )}
        {mandate.nextCheckAt !== null && (
          <p>
            计划检查　
            <time dateTime={mandate.nextCheckAt}>
              {dateFormat.format(new Date(mandate.nextCheckAt))}
            </time>
          </p>
        )}
      </div>
      <div className="bg-secondary/60 mt-3 rounded-lg px-4 py-3">
        <MandateCheckStatus
          busy={busy}
          mandate={mandate}
          onRetry={onRetry}
          secConfigured={secConfigured}
          submitting={submittingRetry}
        />
        {mandate.findings.length > 0 ? (
          <div className="divide-border divide-y">
            {[...mandate.findings].sort(compareReviews).map((item, index) => (
              <details className="py-1" key={item.accession} open={index === 0}>
                <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium wrap-anywhere focus-visible:outline-2">
                  {item.latestDecision ? "已判断 · " : null}
                  发布于 <time dateTime={item.filedOn}>{item.filedOn}</time> ·{" "}
                  {item.form} · {item.title}
                </summary>
                <FilingEvidence filing={item} mandate={mandate} />
              </details>
            ))}
          </div>
        ) : null}
      </div>
      <Button
        className="min-h-11 px-2"
        onClick={viewThesis}
        type="button"
        variant="link"
      >
        查看公司投资理由
      </Button>
      <MandateDecisionHistory
        mandateId={mandate.id}
        revision={local?.revision ?? 0}
      />
      {mandate.status !== "stopped" && (
        <div className="mt-2">
          {confirming ? (
            <p className="text-sm">结束后将保留已有记录，这条委托无法恢复。</p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {confirming ? (
              <>
                <Button
                  className="min-h-11"
                  disabled={busy}
                  onClick={stop}
                  type="button"
                  variant="destructive"
                >
                  确认结束
                </Button>
                <Button
                  className="min-h-11"
                  disabled={busy}
                  onClick={toggleConfirmation}
                  type="button"
                  variant="ghost"
                >
                  取消
                </Button>
              </>
            ) : (
              <>
                <Button
                  className="min-h-11"
                  disabled={busy}
                  onClick={toggle}
                  type="button"
                  variant="outline"
                >
                  {mandate.status === "active" ? "暂停跟踪" : "恢复跟踪"}
                </Button>
                <Button
                  className="text-muted-foreground min-h-11"
                  disabled={busy}
                  onClick={toggleConfirmation}
                  type="button"
                  variant="ghost"
                >
                  结束委托
                </Button>
              </>
            )}
          </div>
        </div>
      )}
      {error !== null && (
        <p className="text-destructive mt-2 text-sm" role="alert">
          {error}
        </p>
      )}
    </article>
  );
}
