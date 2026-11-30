"use client";

import type { Mandate, ReviseMandateQuestion } from "@milo/contracts";
import {
  type ChangeEvent,
  type FormEvent,
  useCallback,
  useId,
  useRef,
  useState,
} from "react";
import { fieldClass } from "@/components/issuer-picker";
import { Button } from "@/components/ui/button";

export type RevisionResult =
  | { kind: "saved" }
  | { kind: "conflict"; latest: Mandate }
  | { kind: "error"; message: string };
export type ReviseQuestion = (
  id: string,
  patch: ReviseMandateQuestion
) => Promise<RevisionResult>;

interface Draft {
  base: string;
  revision: number;
  text: string;
}

export function MandateQuestionEditor({
  mandate,
  busy,
  onRevise,
}: {
  mandate: Mandate;
  busy: boolean;
  onRevise: ReviseQuestion;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const lastRequest = useRef<ReviseMandateQuestion | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const stopped = mandate.status === "stopped";
  const open = useCallback(() => {
    setDraft({
      base: mandate.question,
      revision: mandate.questionRevision,
      text: mandate.question,
    });
    setError("");
    setNotice("");
    lastRequest.current = null;
    requestAnimationFrame(() => textarea.current?.focus());
  }, [mandate.question, mandate.questionRevision]);
  const close = useCallback(() => {
    setDraft(null);
    setError("");
    setNotice("");
    requestAnimationFrame(() => button.current?.focus());
  }, []);
  const update = useCallback((event: ChangeEvent<HTMLTextAreaElement>) => {
    const text = event.target.value;
    setDraft((current) => current && { ...current, text });
  }, []);
  const save = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const question = draft?.text.trim();
      if (!(draft && question) || question === draft.base || busy || stopped) {
        return;
      }
      setError("");
      if (!globalThis.crypto?.randomUUID) {
        setError("请通过本机地址或已配对的 HTTPS 地址保存。");
        return;
      }
      const previous = lastRequest.current;
      const request: ReviseMandateQuestion =
        previous?.question === question &&
        previous.expectedQuestionRevision === draft.revision
          ? previous
          : {
              action: "revise-question",
              expectedQuestionRevision: draft.revision,
              question,
              requestId: crypto.randomUUID(),
            };
      lastRequest.current = request;
      const result = await onRevise(mandate.id, request);
      if (result.kind === "error") {
        setError(result.message);
        return;
      }
      if (result.kind === "conflict") {
        const { latest } = result;
        setDraft(
          (current) =>
            current && {
              ...current,
              base: latest.question,
              revision: latest.questionRevision,
            }
        );
        setNotice(
          latest.status === "stopped"
            ? "这项委托已在另一处结束。你的草稿仍可复制。"
            : "另一处已修改跟踪问题。请对照上方的最新问题，确认后再保存你的草稿。"
        );
        return;
      }
      close();
      setNotice("跟踪问题已更新。");
    },
    [busy, close, draft, mandate.id, onRevise, stopped]
  );

  return (
    <div className="mt-1 min-w-0">
      {draft || stopped ? null : (
        <Button
          className="min-h-11 px-2"
          disabled={busy}
          onClick={open}
          ref={button}
          type="button"
          variant="link"
        >
          修改跟踪问题
        </Button>
      )}
      {draft !== null && (
        <form
          className="mt-2 grid min-w-0 gap-2"
          data-milo-question-draft=""
          onSubmit={save}
        >
          <label className="text-sm font-medium" htmlFor={id}>
            修改跟踪问题
          </label>
          <textarea
            aria-describedby={`${id}-scope`}
            className={fieldClass}
            disabled={busy}
            id={id}
            maxLength={2000}
            onChange={update}
            readOnly={stopped}
            ref={textarea}
            required
            rows={3}
            value={draft.text}
          />
          <p
            className="text-muted-foreground text-sm leading-6"
            id={`${id}-scope`}
          >
            新问题从今后收录的披露生效。以前的披露保留收录时的问题。
          </p>
          <div className="flex flex-wrap gap-2">
            {!stopped && (
              <Button
                className="min-h-11"
                disabled={
                  busy || !draft.text.trim() || draft.text.trim() === draft.base
                }
                type="submit"
              >
                保存跟踪问题
              </Button>
            )}
            <Button
              className="min-h-11"
              disabled={busy}
              onClick={close}
              type="button"
              variant="ghost"
            >
              {stopped ? "关闭草稿" : "取消修改"}
            </Button>
          </div>
        </form>
      )}
      {error.length > 0 && (
        <p className="text-destructive mt-1 text-sm" role="alert">
          {error}
        </p>
      )}
      <p
        className="text-muted-foreground mt-1 text-sm empty:hidden"
        role="status"
      >
        {notice}
      </p>
    </div>
  );
}
