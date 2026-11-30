"use client";

import type { Mandate, MandateAction, ReviewContext } from "@milo/contracts";
import { issuerName } from "@milo/domain";
import { ExternalLink } from "lucide-react";
import { type MouseEvent, useCallback, useState } from "react";
import {
  FilingDecisions,
  FollowUpReview,
  filingPublisher,
  MandateDecisionHistory,
} from "@/components/filing-decisions";
import { FilingQuestion, FilingSummary } from "@/components/filing-summary";
import type { OpenIssuerThesis } from "@/components/issuer-picker";
import {
  MandateQuestionEditor,
  type ReviseQuestion,
} from "@/components/mandate-question-editor";
import { FilingThesis } from "@/components/thesis-text";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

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
  onRevise: ReviseQuestion;
  onThesis: OpenIssuerThesis;
  secConfigured: boolean | null;
}

function filingStatus(mandate: Mandate, secConfigured: boolean | null) {
  if (
    mandate.status === "active" &&
    mandate.source === "sec" &&
    secConfigured === false
  ) {
    return "请先在主机配置 SEC_USER_AGENT，再按原启动方式启动 Milo，以便检查美国 SEC 的披露。";
  }
  if (mandate.lastCheckFailed) {
    return "上次检查失败。";
  }
  if (mandate.findings.length > 0) {
    return null;
  }
  if (mandate.status === "active" && mandate.checkedAt === null) {
    return "尚未收到首次检查结果。请保持主机运行，稍后可以点「刷新委托」查看。";
  }
  return "还没有收录的披露。";
}

export function MandateCard({
  busy,
  error,
  mandate,
  onAction,
  onThesis,
  onRevise,
  secConfigured,
}: CardProps) {
  const [revision, setRevision] = useState(0);
  const [savedContext, setSavedContext] = useState<ReviewContext | null>(null);
  const onDecisionSaved = useCallback((context: ReviewContext) => {
    setSavedContext(context);
    setRevision((value) => value + 1);
  }, []);
  const reviewContext =
    savedContext &&
    (!mandate.reviewContext ||
      savedContext.createdAt > mandate.reviewContext.createdAt)
      ? savedContext
      : mandate.reviewContext;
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
  const status = filingStatus(mandate, secConfigured);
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
            上次检查　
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
        {status !== null && (
          <p
            className={cn(
              "text-muted-foreground text-sm",
              mandate.lastCheckFailed && "text-destructive"
            )}
          >
            {status}
          </p>
        )}
        {mandate.findings.length > 0 ? (
          <div className="divide-border divide-y">
            {mandate.findings.map((item, index) => (
              <details className="py-1" key={item.accession} open={index === 0}>
                <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium wrap-anywhere focus-visible:outline-2">
                  发布于 <time dateTime={item.filedOn}>{item.filedOn}</time> ·{" "}
                  {item.form} · {item.title}
                </summary>
                <FilingQuestion question={item.questionAtReview} />
                <FilingSummary
                  filing={item}
                  question={item.questionAtReview ?? ""}
                  text={item.summary}
                />
                <a
                  className="inline-flex min-h-11 items-center gap-1.5 text-sm underline underline-offset-4"
                  href={item.url}
                  referrerPolicy="no-referrer"
                  rel="noreferrer"
                  target="_blank"
                >
                  查看{filingPublisher(item)}原文
                  <ExternalLink aria-hidden="true" className="size-3.5" />
                </a>
                <FilingThesis thesis={item.thesisAtReview} />
                <FollowUpReview filing={item} />
                <FilingDecisions
                  filing={item}
                  mandateId={mandate.id}
                  onSaved={onDecisionSaved}
                  reviewContext={reviewContext}
                  status={mandate.status}
                />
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
      <MandateDecisionHistory mandateId={mandate.id} revision={revision} />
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
