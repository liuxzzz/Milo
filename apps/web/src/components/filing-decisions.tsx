"use client";

import {
  type FilingDecision,
  filingDecisionResponseSchema,
  filingDecisionTimelineSchema,
  type StoredFilingEvidence,
} from "@milo/contracts";
import type { FormEvent } from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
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

function DecisionText({ decision }: { decision: FilingDecision }) {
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
    </div>
  );
}

export function filingPublisher(filing: StoredFilingEvidence) {
  return "source" in filing && filing.source === "smic"
    ? "中芯国际官网"
    : "美国 SEC";
}

interface FilingProps {
  filing: StoredFilingEvidence & { latestDecision: FilingDecision | null };
  mandateId: string;
  onSaved: () => void;
}

export function FilingDecisions({ filing, mandateId, onSaved }: FilingProps) {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState<FilingDecision | null>(null);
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
    setEditing((previous) => !previous);
    setError("");
    setNotice("");
  }, []);
  const submit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (active.current) {
        return;
      }
      const data = new FormData(event.currentTarget);
      const assessment = String(data.get("assessment"));
      const note = String(data.get("note") ?? "").trim();
      const payload = JSON.stringify([assessment, note]);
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
        const response = await fetch(
          `/api/mandates/${mandateId}/filings/${encodeURIComponent(filing.accession)}/decisions`,
          {
            method: "POST",
            cache: "no-store",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              assessment,
              note,
              requestId: lastSubmit.current.requestId,
            }),
            signal: controller.signal,
          }
        );
        if (!response.ok) {
          throw new Error("decision_save_failed");
        }
        const { decision } = filingDecisionResponseSchema.parse(
          await response.json()
        );
        if (!controller.signal.aborted) {
          lastSubmit.current = null;
          setSaved(decision);
          setEditing(false);
          setNotice("判断已保存。");
          requestAnimationFrame(() => toggleButton.current?.focus());
          onSaved();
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
    [filing.accession, mandateId, onSaved]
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
          <form className="mt-2" data-milo-decision-draft="" onSubmit={submit}>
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
              <Button className="min-h-12 justify-self-start" type="submit">
                {pending ? "正在保存…" : "保存判断"}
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

interface TimelineEntry {
  decision: FilingDecision;
  filing: StoredFilingEvidence;
}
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
          { cache: "no-store", signal: controller.signal }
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
