"use client";

import {
  type IssuerThesisHistory,
  issuerThesisHistorySchema,
  issuerThesisResponseSchema,
  type SaveIssuerThesis,
} from "@milo/contracts";
import {
  type FormEvent,
  type MouseEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { fieldClass, type IssuerTarget } from "@/components/issuer-picker";
import type { StartMandate } from "@/components/mandate-form";
import { ThesisText } from "@/components/thesis-text";
import { Button } from "@/components/ui/button";

async function readHistory(
  url: string,
  before: number | null,
  signal: AbortSignal
) {
  const response = await fetch(before ? `${url}?before=${before}` : url, {
    cache: "no-store",
    signal,
  });
  if (!response.ok) {
    throw new Error("history_read_failed");
  }
  return issuerThesisHistorySchema.parse(await response.json());
}

async function writeRevision(
  url: string,
  data: SaveIssuerThesis,
  signal: AbortSignal
) {
  const response = await fetch(url, {
    method: "POST",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
    signal,
  });
  if (response.status === 409) {
    return null;
  }
  if (!response.ok) {
    throw new Error("save_failed");
  }
  const { thesis } = issuerThesisResponseSchema.parse(await response.json());
  if (!thesis) {
    throw new Error("missing_thesis");
  }
  return thesis;
}

export function ThesisEditor({
  issuer,
  onEditing,
  onTrack,
}: {
  issuer: IssuerTarget;
  onEditing: (value: boolean) => void;
  onTrack: StartMandate;
}) {
  const url = `/api/theses/${issuer.source}/${encodeURIComponent(issuer.issuerId)}`;
  const id = useId();
  const [page, setPage] = useState<IssuerThesisHistory | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<{
    rationale: string;
    reviewQuestion: string;
  } | null>(null);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const saved = page?.entries[0];
  const active = useRef<AbortController | null>(null);
  const baseRevision = useRef(0);
  const lastRequest = useRef<{ fields: string; id: string } | null>(null);
  const rationaleInput = useRef<HTMLTextAreaElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);

  const load = useCallback(
    async (before: number | null) => {
      if (active.current) {
        return;
      }
      const controller = new AbortController();
      active.current = controller;
      setBusy(true);
      setError("");
      try {
        const next = await readHistory(url, before, controller.signal);
        if (!controller.signal.aborted) {
          setPage((previous) =>
            before && previous
              ? { ...next, entries: [...previous.entries, ...next.entries] }
              : next
          );
          if (before === null) {
            baseRevision.current = next.entries[0]?.revision ?? 0;
          }
          setNeedsRefresh(false);
        }
      } catch {
        if (!controller.signal.aborted) {
          setError("未能读取投资理由，请重试。");
        }
      } finally {
        if (active.current === controller) {
          active.current = null;
          setBusy(false);
        }
      }
    },
    [url]
  );
  useEffect(() => {
    load(null);
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [load]);
  useEffect(() => {
    if (draft) {
      return;
    }
    let pending: AbortController | null = null;
    async function refresh() {
      if (pending || active.current || document.visibilityState !== "visible") {
        return;
      }
      const request = new AbortController();
      pending = request;
      try {
        const newest = await readHistory(url, null, request.signal);
        if (!(request.signal.aborted || active.current)) {
          setPage((current) => {
            const latestRevision = newest.entries[0]?.revision ?? 0;
            const currentRevision = current?.entries[0]?.revision ?? 0;
            return current && currentRevision >= latestRevision
              ? current
              : newest;
          });
        }
      } catch {
        // Keep the last readable version while the phone reconnects.
      } finally {
        pending = null;
      }
    }
    function restore(event: PageTransitionEvent) {
      if (event.persisted) {
        refresh();
      }
    }
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("pageshow", restore);
    return () => {
      pending?.abort();
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("pageshow", restore);
    };
  }, [draft, url]);
  const more = useCallback(
    () => load(page?.nextCursor ?? null),
    [load, page?.nextCursor]
  );
  const retry = useCallback(() => load(null), [load]);
  const startEdit = useCallback(() => {
    baseRevision.current = saved?.revision ?? 0;
    setDraft({
      rationale: saved?.rationale ?? "",
      reviewQuestion: saved?.reviewQuestion ?? "",
    });
    setNotice("");
    setError("");
    onEditing(true);
    requestAnimationFrame(() => rationaleInput.current?.focus());
  }, [onEditing, saved]);
  const finishEdit = useCallback(() => {
    setDraft(null);
    setError("");
    setNotice("");
    onEditing(false);
    requestAnimationFrame(() => editButton.current?.focus());
  }, [onEditing]);
  const track = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      if (saved?.reviewQuestion) {
        onTrack(
          { issuer, question: saved.reviewQuestion },
          event.currentTarget
        );
      }
    },
    [issuer, onTrack, saved]
  );
  const reloadConflict = useCallback(
    async (signal: AbortSignal) => {
      setNeedsRefresh(true);
      setNotice("另一处保存了新版本。草稿已保留，请对照最新版后再保存。");
      const latest = await readHistory(url, null, signal);
      if (!signal.aborted) {
        setPage(latest);
        baseRevision.current = latest.entries[0]?.revision ?? 0;
        setNeedsRefresh(false);
      }
    },
    [url]
  );
  const prepareRevision = useCallback(
    (element: HTMLFormElement): SaveIssuerThesis | null => {
      const form = new FormData(element);
      const rationale = String(form.get("rationale") ?? "").trim();
      const reviewQuestion = String(form.get("reviewQuestion") ?? "").trim();
      if (!rationale) {
        setError("请写下投资理由。");
        rationaleInput.current?.focus();
        return null;
      }
      const expectedRevision = baseRevision.current;
      const fields = JSON.stringify({
        expectedRevision,
        rationale,
        reviewQuestion,
      });
      if (!globalThis.crypto?.randomUUID) {
        setError("请通过本机地址或已配对的 HTTPS 地址打开 Milo。");
        return null;
      }
      if (lastRequest.current?.fields !== fields) {
        lastRequest.current = { fields, id: crypto.randomUUID() };
      }
      return {
        rationale,
        reviewQuestion,
        expectedRevision,
        requestId: lastRequest.current.id,
      };
    },
    []
  );
  const save = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (active.current || !draft || needsRefresh || !page) {
        return;
      }
      const payload = prepareRevision(event.currentTarget);
      if (!payload) {
        return;
      }
      const controller = new AbortController();
      active.current = controller;
      setBusy(true);
      setError("");
      setNotice("");
      try {
        const thesis = await writeRevision(url, payload, controller.signal);
        if (!thesis) {
          await reloadConflict(controller.signal);
          return;
        }
        if (!controller.signal.aborted) {
          setPage({
            ...page,
            entries: [
              thesis,
              ...page.entries.filter((item) => item.id !== thesis.id),
            ],
          });
          finishEdit();
          setNotice(`投资理由已保存为第 ${thesis.revision} 版。`);
        }
      } catch {
        if (!controller.signal.aborted) {
          setError("未能确认最新版本，请检查连接后重试。");
        }
      } finally {
        if (active.current === controller) {
          active.current = null;
          setBusy(false);
        }
      }
    },
    [
      draft,
      finishEdit,
      needsRefresh,
      page,
      prepareRevision,
      reloadConflict,
      url,
    ]
  );
  const status = busy ? "正在同步投资理由…" : notice;
  return (
    <div className="mt-3 min-w-0">
      {saved ? (
        <div className="border-border border-l-2 pl-3">
          <h4 className="mb-1 text-sm font-medium">当前投资理由</h4>
          <ThesisText thesis={saved} />
        </div>
      ) : null}
      {page && !saved ? (
        <p className="text-muted-foreground text-sm">
          还没有为这家公司保存投资理由。
        </p>
      ) : null}
      {page && !draft ? (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button
            className="min-h-11"
            disabled={busy}
            onClick={startEdit}
            ref={editButton}
            type="button"
            variant="outline"
          >
            {saved ? "修改投资理由" : "写下投资理由"}
          </Button>
          {saved?.reviewQuestion ? (
            <Button
              className="min-h-11"
              onClick={track}
              type="button"
              variant="outline"
            >
              用复查问题新建委托
            </Button>
          ) : null}
        </div>
      ) : null}
      {draft ? (
        <form
          className="bg-secondary/40 border-border my-3 rounded-lg border p-3 sm:p-4"
          onSubmit={save}
        >
          <fieldset className="grid min-w-0 gap-3" disabled={busy}>
            <label className="text-sm font-medium" htmlFor={`${id}-rationale`}>
              我投资这家公司的理由
              <textarea
                className={fieldClass}
                defaultValue={draft.rationale}
                id={`${id}-rationale`}
                maxLength={2000}
                name="rationale"
                ref={rationaleInput}
                required
                rows={3}
              />
            </label>
            <label className="text-sm font-medium" htmlFor={`${id}-review`}>
              想复查的问题（可选）
              <textarea
                className={fieldClass}
                defaultValue={draft.reviewQuestion}
                id={`${id}-review`}
                maxLength={1000}
                name="reviewQuestion"
                rows={2}
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <Button
                className="min-h-11"
                disabled={needsRefresh}
                type="submit"
              >
                保存投资理由
              </Button>
              <Button
                className="min-h-11"
                onClick={finishEdit}
                type="button"
                variant="ghost"
              >
                取消编辑
              </Button>
            </div>
          </fieldset>
        </form>
      ) : null}
      {error ? (
        <p className="text-destructive my-2 text-sm" role="alert">
          {error}
        </p>
      ) : null}
      <p
        aria-live="polite"
        className="text-muted-foreground mt-2 text-sm empty:hidden"
      >
        {status}
      </p>
      {needsRefresh || (!page && error) ? (
        <Button
          className="min-h-11"
          disabled={busy}
          onClick={retry}
          type="button"
          variant="outline"
        >
          重新读取最新版
        </Button>
      ) : null}
      {page && (page.entries.length > 1 || page.nextCursor !== null) ? (
        <details className="border-border mt-3 border-t">
          <summary className="min-h-11 cursor-pointer content-center rounded-sm text-sm font-medium focus-visible:outline-2">
            查看历史版本
          </summary>
          <ol className="divide-border divide-y">
            {page.entries.slice(1).map((entry) => (
              <li className="py-3" key={entry.id}>
                <ThesisText thesis={entry} />
              </li>
            ))}
          </ol>
          {page.nextCursor ? (
            <Button
              className="min-h-11"
              disabled={busy}
              onClick={more}
              type="button"
              variant="outline"
            >
              读取更早版本
            </Button>
          ) : null}
        </details>
      ) : null}
    </div>
  );
}
