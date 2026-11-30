"use client";

import {
  type FilingDecision,
  filingDecisionResponseSchema,
  filingDecisionTimelineSchema,
  type Mandate,
  mandateListSchema,
  mandateQuestionHeaders,
  type ReviewContext,
  type StoredFilingEvidence,
} from "@milo/contracts";
import type { FormEvent } from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  focusDecisionDraft,
  useFilingDecisions,
} from "@/components/filing-decision-state";
import { FilingQuestion, FilingSummary } from "@/components/filing-summary";
import { FollowUpQuestion } from "@/components/follow-up-question";
import { FilingThesis } from "@/components/thesis-text";
import { Button } from "@/components/ui/button";

const choices: Record<FilingDecision["assessment"], string> = {
  keep: "维持原判断",
  revisit: "重新评估",
  insufficient: "证据不足",
};
const fields =
  "border-input bg-background mt-1 block min-h-12 w-full rounded-lg border px-3 py-2 text-base focus-visible:outline-2";
const dateFormat = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "medium",
  timeStyle: "short",
});

export function DecisionText({
  decision,
}: {
  decision: Pick<
    FilingDecision,
    "assessment" | "note" | "createdAt" | "followUpQuestion"
  >;
}) {
  return (
    <div className="min-w-0 text-sm">
      <p className="flex flex-wrap items-baseline gap-x-2">
        <strong className="font-medium">{choices[decision.assessment]}</strong>
        <time className="text-muted-foreground" dateTime={decision.createdAt}>
          {dateFormat.format(new Date(decision.createdAt))}
        </time>
      </p>
      {decision.note.length > 0 && (
        <p className="mt-1 leading-6 wrap-anywhere whitespace-pre-wrap">
          {decision.note}
        </p>
      )}
      {decision.followUpQuestion.length > 0 && (
        <p className="mt-1 leading-6 wrap-anywhere whitespace-pre-wrap">
          <span className="text-muted-foreground">当时交代的复查问题　</span>
          {decision.followUpQuestion}
        </p>
      )}
    </div>
  );
}

export function filingPublisher(filing: StoredFilingEvidence) {
  return "source" in filing && filing.source === "smic"
    ? "中芯国际官网"
    : "美国 SEC";
}

export function FollowUpReview({
  filing,
}: {
  filing: Mandate["findings"][number];
}) {
  const prior = filing.priorDecision;
  if (!prior) {
    return null;
  }
  return (
    <section
      aria-label="复查此前判断"
      className="border-border my-2 border-l-2 pl-3"
    >
      <h3 className="mb-1 text-sm font-medium">此前确认的判断</h3>
      <DecisionText decision={prior} />
      <a
        className="inline-flex min-h-11 items-center text-sm wrap-anywhere underline underline-offset-4"
        href={prior.url}
        rel="noreferrer"
        target="_blank"
      >
        上次依据 · {prior.filedOn} · {prior.title} ↗
      </a>
      {filing.followUpSummary ? (
        <div className="py-2">
          <h3 className="text-sm font-medium">本期披露的复查结果</h3>
          <div className="mt-1">
            <FilingSummary
              filing={filing}
              question={prior.followUpQuestion}
              text={filing.followUpSummary}
            />
          </div>
        </div>
      ) : null}
    </section>
  );
}

function saveLabel(original: string, next: string) {
  if (original === next) {
    return "保存判断";
  }
  if (!next) {
    return "保存判断并结束额外复查";
  }
  return original ? "保存判断并替换复查问题" : "保存判断并添加复查问题";
}

async function latestReviewContext(mandateId: string, signal: AbortSignal) {
  const response = await fetch("/api/mandates", {
    cache: "no-store",
    headers: mandateQuestionHeaders,
    signal,
  });
  if (!response.ok) {
    throw new Error("mandate_read_failed");
  }
  const result = mandateListSchema.parse(await response.json());
  const mandate = result.mandates.find((entry) => entry.id === mandateId);
  if (!mandate) {
    throw new Error("mandate_missing");
  }
  return mandate.reviewContext;
}

async function writeDecision(
  mandateId: string,
  accession: string,
  payload: string,
  signal: AbortSignal
) {
  const response = await fetch(
    `/api/mandates/${mandateId}/filings/${encodeURIComponent(accession)}/decisions`,
    {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: payload,
      signal,
    }
  );
  if (response.status === 409) {
    const body: unknown = await response.json();
    if (
      body &&
      typeof body === "object" &&
      "error" in body &&
      body.error &&
      typeof body.error === "object" &&
      "code" in body.error &&
      body.error.code === "decision_changed"
    ) {
      return null;
    }
  }
  if (!response.ok) {
    throw new Error("decision_save_failed");
  }
  return filingDecisionResponseSchema.parse(await response.json()).decision;
}

interface FilingProps {
  filing: Mandate["findings"][number];
  mandateId: string;
  reviewContext: ReviewContext | null;
  status: Mandate["status"];
}

export function FilingDecisions({
  filing,
  mandateId,
  reviewContext: serverContext,
  status,
}: FilingProps) {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(false);
  const [base, setBase] = useState<ReviewContext | null>(null);
  const [question, setQuestion] = useState("");
  const original = base?.followUpQuestion ?? "";
  const next = question.trim();
  const scope =
    original.length > 0
      ? "已填入整项委托当前的复查问题。改写会替换它，清空并保存会结束这项额外复查。"
      : "填入的问题将用于这项委托后续的新披露。";
  const submitLabel = pending ? "正在保存…" : saveLabel(original, next);
  const { local, reviewContext, onSaved } = useFilingDecisions(
    mandateId,
    serverContext
  );
  const saved = local?.byFiling[filing.accession];
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const lastSubmit = useRef<{ fields: string; requestId: string } | null>(null);
  const active = useRef<AbortController | null>(null);
  const toggleButton = useRef<HTMLButtonElement>(null);
  const savedIsNewer =
    saved &&
    (!filing.latestDecision ||
      saved.createdAt >= filing.latestDecision.createdAt);
  const current = savedIsNewer ? saved : filing.latestDecision;

  const recordLabel = current ? "追加判断" : "记录我的判断";
  const entryLabel = editing ? "取消记录" : recordLabel;
  useEffect(() => () => active.current?.abort(), []);
  const toggle = useCallback(() => {
    const other = document.querySelector<HTMLFormElement>(
      `form[data-milo-decision-draft="${mandateId}/${filing.accession}"]`
    );
    if (
      !editing &&
      other &&
      focusDecisionDraft(other.parentElement ?? document)
    ) {
      return;
    }
    setEditing((previous) => !previous);
    setBase(reviewContext);
    setQuestion(reviewContext?.followUpQuestion ?? "");
    setError("");
    setNotice("");
  }, [editing, filing.accession, mandateId, reviewContext]);
  const refreshConflict = useCallback(
    async (signal: AbortSignal) => {
      const context = await latestReviewContext(mandateId, signal);
      if (signal.aborted) {
        return;
      }
      if (next === original) {
        setQuestion(context?.followUpQuestion ?? "");
      }
      setBase(context);
      if (context) {
        onSaved(context);
      }
      const activeQuestion = context?.followUpQuestion
        ? `当前复查问题是「${context.followUpQuestion}」。`
        : "当前没有额外复查问题。";
      setError(
        `这项委托的最新判断已经改变。${activeQuestion}请核对表单后再次保存。`
      );
    },
    [mandateId, next, onSaved, original]
  );
  const submit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (active.current) {
        return;
      }
      const data = new FormData(event.currentTarget);
      const assessment = String(data.get("assessment"));
      const note = String(data.get("note") ?? "").trim();
      const input = {
        assessment,
        note,
        expectedPriorDecisionId: base?.decisionId ?? null,
        followUpQuestion: next === original ? undefined : next,
      };
      const payload = JSON.stringify(input);
      const controller = new AbortController();
      active.current = controller;
      setPending(true);
      setError("");
      try {
        if (lastSubmit.current?.fields !== payload) {
          lastSubmit.current = {
            fields: payload,
            requestId: globalThis.crypto.randomUUID(),
          };
        }
        const decision = await writeDecision(
          mandateId,
          filing.accession,
          JSON.stringify({ ...input, requestId: lastSubmit.current.requestId }),
          controller.signal
        );
        if (!decision) {
          await refreshConflict(controller.signal);
          return;
        }
        if (!controller.signal.aborted) {
          lastSubmit.current = null;
          setEditing(false);
          setNotice("判断已保存。");
          requestAnimationFrame(() => toggleButton.current?.focus());
          onSaved({
            decisionId: decision.id,
            assessment: decision.assessment,
            note: decision.note,
            createdAt: decision.createdAt,
            followUpQuestion: decision.followUpQuestion,
            accession: filing.accession,
            filedOn: filing.filedOn,
            title: filing.title,
            url: filing.url,
          });
        }
      } catch {
        if (!controller.signal.aborted) {
          setError("保存结果未确认。请检查连接后重试，填写的内容已保留。");
        }
      } finally {
        if (!controller.signal.aborted) {
          setPending(false);
        }
        active.current = null;
      }
    },
    [
      base?.decisionId,
      filing,
      mandateId,
      next,
      onSaved,
      original,
      refreshConflict,
    ]
  );

  return (
    <section
      aria-labelledby={`${id}-heading`}
      className="border-border mt-1 border-t pt-3 pb-2"
    >
      <h3 className="mb-1 text-sm font-medium" id={`${id}-heading`}>
        我的判断
      </h3>
      {current ? <DecisionText decision={current} /> : null}
      <Button
        aria-controls={`${id}-form`}
        aria-expanded={editing}
        className="min-h-11"
        disabled={pending}
        onClick={toggle}
        ref={toggleButton}
        type="button"
        variant="outline"
      >
        {entryLabel}
      </Button>
      <div id={`${id}-form`}>
        {editing ? (
          <form
            className="mt-2"
            data-milo-decision-draft={`${mandateId}/${filing.accession}`}
            onSubmit={submit}
          >
            <fieldset className="grid min-w-0 gap-3" disabled={pending}>
              <div>
                <label className="text-sm" htmlFor={`${id}-assessment`}>
                  这份披露对你的判断有何影响？
                </label>
                <select
                  className={fields}
                  defaultValue=""
                  id={`${id}-assessment`}
                  name="assessment"
                  required
                >
                  <option disabled value="">
                    请选择
                  </option>
                  {Object.entries(choices).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-sm" htmlFor={`${id}-note`}>
                  判断依据（可选）
                </label>
                <textarea
                  className={fields}
                  id={`${id}-note`}
                  maxLength={1000}
                  name="note"
                  rows={2}
                />
              </div>
              <div>
                <FollowUpQuestion
                  className={fields}
                  filing={filing}
                  id={id}
                  onChange={setQuestion}
                  question={question}
                  savedQuestion={original}
                />
                <p
                  className="text-muted-foreground mt-1 text-sm leading-6"
                  id={`${id}-scope`}
                >
                  {scope}
                  {status === "stopped" &&
                    "这项委托已结束，本次判断会保留在记录中。"}
                  {base && base.accession !== filing.accession
                    ? `上一次判断记录在 ${base.filedOn} 的披露下。`
                    : null}
                </p>
              </div>
              <Button className="min-h-12 justify-self-start" type="submit">
                {submitLabel}
              </Button>
            </fieldset>
          </form>
        ) : null}
      </div>
      {error.length > 0 && (
        <p className="text-destructive mt-2 text-sm" role="alert">
          {error}
        </p>
      )}
      <p
        aria-live="polite"
        className="text-muted-foreground text-sm empty:hidden"
      >
        {notice}
      </p>
    </section>
  );
}

type TimelineEntry = ReturnType<
  typeof filingDecisionTimelineSchema.parse
>["entries"][number];
interface HistoryProps {
  mandateId: string;
  revision: number;
}

export function MandateDecisionHistory({ mandateId, revision }: HistoryProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [snapshot, setPage] = useState<{
    revision: number;
    entries: TimelineEntry[];
    nextCursor: string | null;
  } | null>(null);
  const [pending, setPending] = useState(false);
  const [failedCursor, setFailedCursor] = useState<string | null | undefined>();
  const error = failedCursor !== undefined;
  const page = snapshot?.revision === revision ? snapshot : null;
  const active = useRef<AbortController | null>(null);
  const load = useCallback(
    async (before: string | null) => {
      active.current?.abort();
      const controller = new AbortController();
      active.current = controller;
      setPending(true);
      setFailedCursor(undefined);
      try {
        const query = before ? `?${new URLSearchParams({ before })}` : "";
        const result = await fetch(
          `/api/mandates/${mandateId}/decisions${query}`,
          {
            cache: "no-store",
            headers: mandateQuestionHeaders,
            signal: controller.signal,
          }
        );
        if (!result.ok) {
          throw new Error("history_read_failed");
        }
        const next = filingDecisionTimelineSchema.parse(await result.json());
        if (!controller.signal.aborted) {
          setPage((previous) => ({
            entries:
              before && previous
                ? [...previous.entries, ...next.entries]
                : next.entries,
            nextCursor: next.nextCursor,
            revision,
          }));
        }
      } catch {
        if (!controller.signal.aborted) {
          setFailedCursor(before);
        }
      } finally {
        if (!controller.signal.aborted) {
          setPending(false);
        }
      }
    },
    [mandateId, revision]
  );
  useEffect(() => {
    if (open) {
      load(null);
    }
    return () => active.current?.abort();
  }, [load, open]);
  const toggle = useCallback(() => setOpen((prior) => !prior), []);
  const more = useCallback(
    () =>
      load(
        failedCursor === undefined ? (page?.nextCursor ?? null) : failedCursor
      ),
    [failedCursor, load, page?.nextCursor]
  );
  return (
    <div className="mt-2">
      <Button
        aria-controls={id}
        aria-expanded={open}
        className="min-h-11"
        onClick={toggle}
        type="button"
        variant="ghost"
      >
        {open ? "收起判断记录" : "查看委托判断记录"}
      </Button>
      <div hidden={!open} id={id}>
        {page && page.entries.length === 0 ? (
          <p className="text-muted-foreground mt-1 text-sm">
            尚未记录个人判断。
          </p>
        ) : null}
        <ol className="divide-border divide-y">
          {page?.entries.map(({ decision, filing }) => (
            <li className="py-3" key={decision.id}>
              <FilingQuestion question={filing.questionAtReview} />
              <FilingThesis thesis={filing.thesisAtReview} />
              <DecisionText decision={decision} />
              <a
                className="text-muted-foreground inline-flex min-h-11 items-center text-sm wrap-anywhere underline underline-offset-4"
                href={filing.url}
                rel="noreferrer"
                target="_blank"
              >
                {filingPublisher(filing)} · {filing.filedOn} · {filing.form} ·{" "}
                {filing.title} ↗
              </a>
            </li>
          ))}
        </ol>
        {error ? (
          <p className="text-destructive text-sm" role="alert">
            未能读取判断记录，请重试。
          </p>
        ) : null}
        {pending ? (
          <p className="text-muted-foreground text-sm" role="status">
            正在读取判断记录…
          </p>
        ) : null}
        {(error || page?.nextCursor) && !pending ? (
          <Button
            className="min-h-11"
            onClick={more}
            type="button"
            variant="outline"
          >
            {error ? "重试读取" : "查看更早记录"}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
