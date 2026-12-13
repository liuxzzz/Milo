"use client";

import {
  type CreateMandate,
  type Mandate,
  type MandateAction,
  mandateListSchema,
  mandateQuestionHeaders,
  mandateResponseSchema,
  type PatchMandate,
  type ReviseMandateQuestion,
} from "@milo/contracts";
import { issuerName, pendingReviews } from "@milo/domain";
import { ChevronRight, Plus, RefreshCw, X } from "lucide-react";
import {
  type MouseEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { ReviewHome } from "@/components/assistant-ui/review-home";
import { FilingDecisionProvider } from "@/components/filing-decision-state";
import { FilingInbox } from "@/components/filing-inbox";
import { InvestmentProfile } from "@/components/investment-profile";
import type { OpenIssuerThesis } from "@/components/issuer-picker";
import { MandateCard } from "@/components/mandate-card";
import {
  type MandateContext,
  MandateForm,
  type StartMandate,
} from "@/components/mandate-form";
import type { RevisionResult } from "@/components/mandate-question-editor";
import {
  ThesisWorkspace,
  type ThesisWorkspaceHandle,
} from "@/components/thesis-workspace";
import { Button } from "@/components/ui/button";

const draftSelector = "[data-milo-decision-draft], [data-milo-question-draft]";

class MandateRequestError extends Error {
  readonly code: unknown;
  constructor(message: string, code: unknown) {
    super(message);
    this.code = code;
  }
}

async function requestJson(
  url: string,
  options: RequestInit
): Promise<unknown> {
  const headers = new Headers(options.headers);
  for (const [name, value] of Object.entries(mandateQuestionHeaders)) {
    headers.set(name, value);
  }
  const response = await fetch(url, { ...options, headers, cache: "no-store" });
  const data: unknown = await response.json();
  if (response.ok) {
    return data;
  }
  if (
    data &&
    typeof data === "object" &&
    "error" in data &&
    data.error &&
    typeof data.error === "object" &&
    "message" in data.error &&
    typeof data.error.message === "string"
  ) {
    throw new MandateRequestError(
      data.error.message,
      "code" in data.error ? data.error.code : null
    );
  }
  throw new Error("暂时无法访问委托，请重试。");
}

async function patchMandate(
  id: string,
  patch: PatchMandate,
  signal: AbortSignal
) {
  const body = await requestJson(`/api/mandates/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
    signal,
  });
  const response = mandateResponseSchema.safeParse(body);
  if (!response.success || response.data.mandate.id !== id) {
    throw new Error("操作结果暂不能确认，请重试。");
  }
  return response.data.mandate;
}

async function readMandates(signal: AbortSignal) {
  const body = await requestJson("/api/mandates", { signal });
  const parsed = mandateListSchema.safeParse(body);
  if (!parsed.success) {
    throw new Error("委托列表格式异常，请刷新重试。");
  }
  return parsed.data;
}

async function reviseMandate(
  id: string,
  patch: ReviseMandateQuestion,
  signal: AbortSignal
) {
  try {
    const mandate = await patchMandate(id, patch, signal);
    return { mandate, conflict: mandate.question !== patch.question };
  } catch (cause) {
    if (
      !(
        cause instanceof MandateRequestError &&
        (cause.code === "question_changed" || cause.code === "mandate_stopped")
      )
    ) {
      throw cause;
    }
    const list = await readMandates(signal);
    const mandate = list.mandates.find((item) => item.id === id);
    if (!mandate) {
      throw new Error("找不到这项委托。", { cause });
    }
    return { mandate, conflict: true };
  }
}

function openDecisionDrafts() {
  return new Set(
    Array.from(
      document.querySelectorAll<HTMLFormElement>(
        "form[data-milo-decision-draft]"
      ),
      (form) => form.dataset.miloDecisionDraft
    )
  );
}

// A fresh ten-filing window can omit an older filing whose decision form is still being edited.
function keepEditedFindings(
  updated: Mandate,
  before: Mandate | undefined,
  drafts: ReadonlySet<string | undefined>
) {
  if (!before || drafts.size === 0) {
    return updated;
  }
  const held = before.findings.filter(
    (item) =>
      drafts.has(`${updated.id}/${item.accession}`) &&
      !updated.findings.some((next) => next.accession === item.accession)
  );
  return held.length
    ? { ...updated, findings: [...updated.findings, ...held] }
    : updated;
}

async function retryMandate(
  id: string,
  expectedNextCheckAt: string,
  signal: AbortSignal
) {
  try {
    const mandate = await patchMandate(
      id,
      { action: "retry-check", expectedNextCheckAt },
      AbortSignal.any([signal, AbortSignal.timeout(15_000)])
    );
    return { mandate, enabledSources: null, error: null };
  } catch (cause) {
    signal.throwIfAborted();
    // A lost response may follow a successful queue write. Check the current state before offering another retry.
    const list = await readMandates(
      AbortSignal.any([signal, AbortSignal.timeout(12_000)])
    ).catch(() => null);
    const mandate = list?.mandates.find((item) => item.id === id);
    const recoveryVisible =
      mandate &&
      (mandate.retryState === "checking" ||
        mandate.retryState === "queued" ||
        !mandate.lastCheckFailed);
    let error =
      recoveryVisible && !(cause instanceof MandateRequestError) ? null : cause;
    if (error instanceof DOMException && error.name === "TimeoutError") {
      error = new Error("重试请求超时，请刷新委托查看最新状态。", { cause });
    }
    return { mandate, enabledSources: list?.enabledSources, error };
  }
}

function useDueChecks(
  dueAt: number | null,
  count: number,
  retryInProgress: boolean,
  refreshQuietly: (signal: AbortSignal) => Promise<void>
) {
  useEffect(() => {
    if (!Number.isFinite(dueAt) || count === 0) {
      return;
    }
    let remaining = 18;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let active: AbortController | null = null;
    let disposed = false;

    function schedule(delay: number) {
      clearTimeout(timeout);
      if (
        !disposed &&
        (remaining > 0 || retryInProgress) &&
        document.visibilityState === "visible"
      ) {
        timeout = setTimeout(check, delay);
      }
    }
    async function check() {
      if (document.querySelector(draftSelector)) {
        schedule(8000);
        return;
      }
      remaining = Math.max(0, remaining - 1);
      const request = new AbortController();
      active = request;
      const deadline = setTimeout(() => request.abort(), 12_000);
      try {
        await refreshQuietly(request.signal);
      } catch {
        // Manual refresh reports connection errors; background checks leave the current result available.
      } finally {
        clearTimeout(deadline);
        active = null;
        const normalDelay = remaining > 12 ? 4000 : 10_000;
        schedule(remaining === 0 ? 30_000 : normalDelay);
      }
    }
    function onVisibility() {
      if (document.visibilityState !== "visible") {
        clearTimeout(timeout);
        active?.abort();
      } else if (!active) {
        remaining = 18;
        schedule(
          retryInProgress ? 1500 : Math.max(1500, (dueAt ?? 0) - Date.now())
        );
      }
    }
    onVisibility();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      disposed = true;
      clearTimeout(timeout);
      active?.abort();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [count, dueAt, refreshQuietly, retryInProgress]);
}

function reviewStatus(row: Mandate, sec: boolean | null) {
  if (row.source === "sec" && sec === false) {
    return "待配置 SEC";
  }
  if (row.lastCheckFailed) {
    return "检查失败";
  }
  const [first] = pendingReviews([row]);
  if (first?.filing.watch?.outcome === "triggered") {
    return "优先复查";
  }
  if (first?.filing.watch?.outcome === "unknown") {
    return "缺少可比数据";
  }
  if (first) {
    return "待判断";
  }
  return row.checkedAt ? "跟踪中" : "待首次检查";
}
interface Feedback {
  key: string;
  message: string;
}

export function MandateWorkspace({
  id: conversationId,
  compact,
  running,
}: {
  id: string;
  compact: boolean;
  running: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const thesis = useRef<ThesisWorkspaceHandle>(null);
  const [selection, setSelection] = useState("");
  const [hasOpened, setHasOpened] = useState(false);
  const onThesis = useCallback<OpenIssuerThesis>((issuer, trigger) => {
    const panel = thesis.current;
    if (panel) {
      panel.open(issuer, trigger);
    }
  }, []);
  const [mandates, setMandates] = useState<Mandate[] | null>(null);
  const [enabledSources, setEnabledSources] = useState<
    Mandate["source"][] | null
  >(null);
  const secConfigured = enabledSources?.includes("sec") ?? null;
  const version = useRef(0);
  const [busy, setBusy] = useState<string | null>("list");
  const [error, setError] = useState<Feedback | null>(null);
  const [notice, setNotice] = useState("");
  const [editor, setEditor] = useState<{
    context: MandateContext | null;
    trigger: HTMLButtonElement;
  } | null>(null);
  const editing = editor !== null;
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [existingDraft, setExistingDraft] = useState(false);
  const active = useRef<AbortController | null>(null);
  const createButton = useRef<HTMLButtonElement>(null);

  const perform = useCallback(
    async (key: string, operation: (signal: AbortSignal) => Promise<void>) => {
      if (active.current) {
        return;
      }
      version.current += 1;
      const controller = new AbortController();
      active.current = controller;
      setBusy(key);
      setError(null);
      setNotice("");
      try {
        await operation(controller.signal);
      } catch (cause) {
        if (!controller.signal.aborted) {
          const message =
            cause instanceof Error &&
            !(cause instanceof SyntaxError || cause instanceof TypeError)
              ? cause.message
              : "未能连接到 Milo，请检查连接后重试。";
          setError({ key, message });
          return message;
        }
      } finally {
        if (active.current === controller) {
          active.current = null;
          setBusy(null);
        }
      }
    },
    []
  );

  const refresh = useCallback(
    () =>
      perform("list", async (signal) => {
        const list = await readMandates(signal);
        if (!signal.aborted) {
          const drafts = openDecisionDrafts();
          setMandates((current) =>
            drafts.size
              ? list.mandates.map((item) =>
                  keepEditedFindings(
                    item,
                    current?.find((before) => before.id === item.id),
                    drafts
                  )
                )
              : list.mandates
          );
          setEnabledSources(list.enabledSources);
        }
      }),
    [perform]
  );

  const quietRefresh = useCallback(async (signal: AbortSignal) => {
    if (active.current) {
      return;
    }
    const originalVersion = version.current;
    const list = await readMandates(signal);
    if (
      !signal.aborted &&
      originalVersion === version.current &&
      !document.querySelector(draftSelector)
    ) {
      setMandates(list.mandates);
      setEnabledSources(list.enabledSources);
    }
  }, []);
  const scheduled = mandates?.filter(
    (mandate) =>
      mandate.status === "active" &&
      mandate.nextCheckAt !== null &&
      (enabledSources?.includes(mandate.source) ?? mandate.source === "smic")
  );
  const dueAt = scheduled?.reduce((earliest, item) => {
    const at = Date.parse(item.nextCheckAt ?? "");
    return Math.min(earliest, at);
  }, Number.POSITIVE_INFINITY);
  useDueChecks(
    Number.isFinite(dueAt) ? (dueAt ?? null) : null,
    scheduled?.length ?? 0,
    scheduled?.some(
      (item) => item.retryState === "queued" || item.retryState === "checking"
    ) ?? false,
    quietRefresh
  );

  useEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
    },
    []
  );

  useEffect(() => {
    if (editing) {
      return;
    }
    const refreshOnReturn = () => {
      if (
        document.visibilityState === "visible" &&
        !document.querySelector(draftSelector)
      ) {
        refresh();
      }
    };
    const refreshRestoredPage = (event: PageTransitionEvent) => {
      if (event.persisted) {
        refreshOnReturn();
      }
    };
    document.addEventListener("visibilitychange", refreshOnReturn);
    window.addEventListener("pageshow", refreshRestoredPage);
    return () => {
      document.removeEventListener("visibilitychange", refreshOnReturn);
      window.removeEventListener("pageshow", refreshRestoredPage);
    };
  }, [editing, refresh]);

  const openForm = useCallback(
    (context: MandateContext | null, trigger: HTMLButtonElement) => {
      if (editor) {
        setExistingDraft(true);
      } else {
        setEditor({ context, trigger });
        setExistingDraft(false);
        setError(null);
      }
      requestAnimationFrame(() => titleRef.current?.focus());
    },
    [editor]
  );

  const track = useCallback<StartMandate>(
    (context, button) => openForm(context, button),
    [openForm]
  );
  const show = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      if (!dialog.current?.querySelector(draftSelector)) {
        setSelection(event.currentTarget.value);
      }
      setHasOpened(true);
      dialog.current?.showModal();
      dialog.current?.scrollTo(0, 0);
      if (!editor) {
        void refresh();
      }
    },
    [editor, refresh]
  );
  const start = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      show(event);
      openForm(null, event.currentTarget);
    },
    [show, openForm]
  );
  const close = useCallback(() => dialog.current?.close(), []);
  const back = useCallback(() => setSelection(""), []);
  useEffect(() => {
    if (!running) {
      void refresh();
    }
  }, [running, refresh]);

  const dismissForm = useCallback(() => {
    setEditor(null);
    const trigger = editor?.trigger;
    requestAnimationFrame(() => {
      if (
        trigger?.isConnected &&
        !trigger.disabled &&
        trigger.getClientRects().length > 0
      ) {
        trigger.focus();
      } else {
        createButton.current?.focus();
      }
    });
  }, [editor]);

  const toggleForm = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      if (editing) {
        dismissForm();
      } else {
        openForm(null, event.currentTarget);
      }
    },
    [dismissForm, editing, openForm]
  );

  const save = useCallback(
    async (draft: CreateMandate) => {
      await perform("create", async (signal) => {
        const body = await requestJson("/api/mandates", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(draft),
          signal,
        });
        const parsed = mandateResponseSchema.safeParse(body);
        if (!parsed.success) {
          throw new Error("保存结果暂不能确认，请重试。");
        }
        if (signal.aborted) {
          return;
        }
        const { mandate } = parsed.data;
        setMandates((current) => [
          mandate,
          ...(current ?? []).filter((item) => item.id !== mandate.id),
        ]);
        if (editor?.context && "origin" in editor.context) {
          editor.context.onCreated();
        }
        setSelection(mandate.id);
        setNotice("委托已保存。");
        dialog.current?.scrollTo(0, 0);
        const savedForm = titleRef.current?.closest("form");
        setEditor(null);
        requestAnimationFrame(() => {
          const focused = document.activeElement;
          if (focused === document.body || savedForm?.contains(focused)) {
            createButton.current?.focus();
          }
        });
      });
    },
    [editor, perform]
  );

  const replaceMandate = useCallback((updated: Mandate) => {
    const openDrafts = openDecisionDrafts();
    setMandates((current) =>
      (current ?? []).map((item) =>
        item.id === updated.id
          ? keepEditedFindings(updated, item, openDrafts)
          : item
      )
    );
  }, []);

  const retry = useCallback(
    async (id: string, expectedNextCheckAt: string) => {
      await perform(`retry-${id}`, async (signal) => {
        const result = await retryMandate(id, expectedNextCheckAt, signal);
        if (signal.aborted) {
          return;
        }
        if (result.enabledSources) {
          setEnabledSources(result.enabledSources);
        }
        if (result.mandate) {
          replaceMandate(result.mandate);
        }
        if (result.error) {
          throw result.error;
        }
      });
    },
    [perform, replaceMandate]
  );

  const revise = useCallback(
    async (
      id: string,
      patch: ReviseMandateQuestion
    ): Promise<RevisionResult> => {
      let result: RevisionResult = {
        kind: "error",
        message: "稍后可再次保存，草稿已保留。",
      };
      const message = await perform(`revise-${id}`, async (signal) => {
        const { mandate, conflict } = await reviseMandate(id, patch, signal);
        if (!signal.aborted) {
          replaceMandate(mandate);
          result = conflict
            ? { kind: "conflict", latest: mandate }
            : { kind: "saved" };
        }
      });
      return message ? { kind: "error", message } : result;
    },
    [perform, replaceMandate]
  );

  const change = useCallback(
    async (id: string, action: MandateAction) => {
      await perform(id, async (signal) => {
        const mandate = await patchMandate(id, { action }, signal);
        if (signal.aborted) {
          return;
        }
        replaceMandate(mandate);
        const notices = {
          pause: "委托已暂停。",
          resume: "委托已恢复。",
          stop: "委托已结束。",
        };
        setNotice(notices[action]);
      });
    },
    [perform, replaceMandate]
  );

  const selected = mandates?.find((row) => row.id === selection);

  return (
    <FilingDecisionProvider>
      <ReviewHome
        compact={compact}
        failed={error?.key === "list"}
        id={conversationId}
        mandates={mandates}
        onNew={start}
        onOpen={show}
        secConfigured={secConfigured}
      />
      <dialog
        aria-label="长期跟踪"
        className="bg-background text-foreground border-border fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-dvh w-full max-w-[42rem] overflow-y-auto overscroll-contain border-l px-5 pb-8 backdrop:bg-black/25 sm:px-8"
        onClose={refresh}
        ref={dialog}
      >
        <section aria-labelledby="mandates-heading" className="min-w-0">
          <div className="border-border bg-background sticky top-0 z-10 flex items-center justify-between gap-2 border-b py-3">
            <h2 className="text-lg font-medium" id="mandates-heading">
              长期跟踪
            </h2>
            <Button
              className="ml-auto min-h-11"
              disabled={busy !== null}
              onClick={toggleForm}
              ref={createButton}
              type="button"
              variant="outline"
            >
              <Plus className={editing ? "rotate-45" : undefined} />
              {editing ? "取消新建" : "新建委托"}
            </Button>
            <Button
              aria-label="关闭长期跟踪"
              className="size-11"
              onClick={close}
              variant="ghost"
            >
              <X />
            </Button>
          </div>
          <div className="mt-4 empty:hidden" id="mandate-form">
            {editor ? (
              <MandateForm
                context={editor.context}
                error={error?.key === "create" ? error.message : null}
                existingDraft={existingDraft}
                onCancel={dismissForm}
                onCreate={save}
                pending={busy}
                secConfigured={secConfigured}
                titleRef={titleRef}
              />
            ) : null}
          </div>
          {selected ? (
            <Button
              className="mt-2 min-h-11 px-0"
              onClick={back}
              variant="link"
            >
              ← 全部委托
            </Button>
          ) : null}
          {!(selected || editing) && (
            <MandateDirectory
              mandates={mandates}
              secConfigured={secConfigured}
              show={show}
            />
          )}
          <div className="mt-4 grid gap-5 empty:hidden">
            {selected && (
              <MandateCard
                busy={busy !== null}
                error={
                  error?.key === selected.id ||
                  error?.key === `retry-${selected.id}`
                    ? error.message
                    : null
                }
                key={selected.id}
                mandate={selected}
                onAction={change}
                onRetry={retry}
                onRevise={revise}
                onThesis={onThesis}
                secConfigured={secConfigured}
                submittingRetry={busy === `retry-${selected.id}`}
              />
            )}
          </div>
          {error?.key === "list" && (
            <p className="text-destructive mt-3 text-sm" role="alert">
              {error.message}
            </p>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button
              className="text-muted-foreground min-h-11 px-2"
              disabled={busy !== null}
              onClick={refresh}
              type="button"
              variant="ghost"
            >
              <RefreshCw aria-hidden="true" />
              {busy === "list" ? "正在读取委托…" : "刷新委托"}
            </Button>
            <span aria-live="polite" className="text-muted-foreground text-sm">
              {notice}
            </span>
          </div>
          <div hidden={editing}>
            <ThesisWorkspace onTrack={track} ref={thesis} />
            <InvestmentProfile />
            {hasOpened && !selected && <FilingInbox mandates={mandates} />}
          </div>
        </section>
      </dialog>
    </FilingDecisionProvider>
  );
}

function MandateDirectory({
  mandates,
  show,
  secConfigured,
}: {
  mandates: Mandate[] | null;
  show: (event: MouseEvent<HTMLButtonElement>) => void;
  secConfigured: boolean | null;
}) {
  const queue = pendingReviews(mandates ?? []);
  return (
    <div className="mt-5">
      {mandates?.length === 0 && (
        <p className="text-muted-foreground text-sm">
          还没有委托。你可以先写下投资原则，或直接新建第一项跟踪。
        </p>
      )}
      {queue.length > 0 && (
        <p className="mb-3 text-sm">
          近期 {queue.length} 份披露待判断 · 每项委托显示最近十份
        </p>
      )}
      {Array.from(
        new Set([...queue.map((item) => item.mandate), ...(mandates ?? [])])
      ).map((row) => (
        <button
          className="border-border hover:bg-secondary flex min-h-16 w-full items-center gap-3 border-b py-3 text-left text-sm"
          key={row.id}
          onClick={show}
          type="button"
          value={row.id}
        >
          <span className="grid min-w-0 flex-1 gap-1">
            <strong className="font-medium">{issuerName(row)}</strong>
            <span className="text-muted-foreground line-clamp-2 wrap-anywhere">
              {row.question}
            </span>
          </span>
          <span className="shrink-0 text-xs">
            {row.status === "active"
              ? reviewStatus(row, secConfigured)
              : { paused: "已暂停", stopped: "已结束" }[row.status]}
          </span>
          <ChevronRight size={16} />
        </button>
      ))}
    </div>
  );
}
