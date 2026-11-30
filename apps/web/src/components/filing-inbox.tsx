"use client";

import {
  type FilingInboxEntry,
  type FilingInboxPage,
  type FilingInboxScope,
  filingInboxPageSchema,
  type Mandate,
  type SetFilingRead,
  setFilingReadSchema,
} from "@milo/contracts";
import {
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { focusDecisionDraft } from "@/components/filing-decision-state";
import { FilingInboxRow, inboxEntryKey } from "@/components/filing-inbox-row";
import { Button } from "@/components/ui/button";

async function readPage(
  scope: FilingInboxScope,
  before: string | null,
  signal: AbortSignal
) {
  const query = new URLSearchParams({ scope });
  if (before) {
    query.set("before", before);
  }
  const response = await fetch(`/api/filing-inbox?${query}`, {
    cache: "no-store",
    signal,
  });
  if (!response.ok) {
    throw new Error("inbox_read_failed");
  }
  return filingInboxPageSchema.parse(await response.json());
}

function joinEntries(previous: FilingInboxEntry[], added: FilingInboxEntry[]) {
  const entries = new Map(
    previous.map((entry) => [inboxEntryKey(entry), entry])
  );
  for (const entry of added) {
    entries.set(inboxEntryKey(entry), entry);
  }
  return [...entries.values()];
}

async function readWindow(
  scope: FilingInboxScope,
  before: string | null,
  count: number,
  signal: AbortSignal
): Promise<FilingInboxPage> {
  let page = await readPage(scope, before, signal);
  if (before) {
    return page;
  }
  for (let index = 1; index < count && page.nextCursor; index += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: The server returns the cursor for the next page.
    const next = await readPage(scope, page.nextCursor, signal);
    page = {
      entries: joinEntries(page.entries, next.entries),
      nextCursor: next.nextCursor,
    };
  }
  return page;
}

async function saveReadState(patch: SetFilingRead, signal: AbortSignal) {
  const response = await fetch("/api/filing-inbox", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  if (!response.ok) {
    throw new Error("mark_failed");
  }
  const saved = setFilingReadSchema.parse(await response.json());
  if (
    saved.mandateId !== patch.mandateId ||
    saved.accession !== patch.accession ||
    saved.isRead !== patch.isRead
  ) {
    throw new Error("mark_mismatch");
  }
}

function hasOpenReading(region: HTMLElement | null) {
  return Boolean(
    region?.querySelector("details[open], [data-milo-decision-draft]")
  );
}

function deferReplacement(
  region: HTMLElement | null,
  before: string | null,
  quiet: boolean
) {
  if (before) {
    return false;
  }
  return quiet
    ? hasOpenReading(region)
    : Boolean(region?.querySelector("[data-milo-decision-draft]"));
}

function appendPage(
  current: FilingInboxPage | null,
  next: FilingInboxPage,
  before: string | null
) {
  if (!(before && current)) {
    return next;
  }
  return {
    entries: joinEntries(current.entries, next.entries),
    nextCursor: next.nextCursor,
  };
}

type Pending = "read" | "more" | "mark" | null;

function InboxList({
  scope,
  mandates,
  region,
  onMarking,
}: {
  scope: FilingInboxScope;
  mandates: Mandate[] | null;
  region: RefObject<HTMLElement | null>;
  onMarking: (value: boolean) => void;
}) {
  const [page, setPage] = useState<FilingInboxPage | null>(null);
  const [busy, setBusy] = useState<Pending>("read");
  const [error, setError] = useState<Pending>(null);
  const [notice, setNotice] = useState("");
  const pages = useRef(1);
  const active = useRef<AbortController | null>(null);
  const background = useRef<AbortController | null>(null);
  const interruptBackground = useCallback(() => {
    if (background.current && active.current === background.current) {
      background.current.abort();
      active.current = null;
      background.current = null;
    }
  }, []);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const markingKey = useRef<string | null>(null);
  const release = useCallback((controller: AbortController) => {
    if (active.current === controller) {
      active.current = null;
      setBusy(null);
    }
  }, []);
  const load = useCallback(
    async (before: string | null, quiet = false) => {
      if (!quiet) {
        interruptBackground();
      }
      if (active.current || deferReplacement(region.current, before, quiet)) {
        return;
      }
      const controller = new AbortController();
      active.current = controller;
      const operation = before ? "more" : "read";
      if (quiet) {
        background.current = controller;
      } else {
        setBusy(operation);
        setError(null);
        setNotice("");
      }
      try {
        const signal = AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(20_000),
        ]);
        const next = await readWindow(scope, before, pages.current, signal);
        if (
          controller.signal.aborted ||
          deferReplacement(region.current, before, quiet)
        ) {
          return;
        }
        setPage((current) => appendPage(current, next, before));
        if (before) {
          pages.current += 1;
        }
        setError((previous) =>
          quiet && previous !== "read" ? previous : null
        );
      } catch {
        if (!(controller.signal.aborted || quiet)) {
          setError(operation);
        }
      } finally {
        release(controller);
      }
    },
    [interruptBackground, region, release, scope]
  );

  const filingKeys = useMemo(
    () =>
      mandates
        ?.flatMap((mandate) =>
          mandate.findings.map((filing) => `${mandate.id}/${filing.accession}`)
        )
        .sort()
        .join(",") ?? null,
    [mandates]
  );
  const observed = useRef<string | null>(null);
  useEffect(() => {
    if (filingKeys === null || observed.current === filingKeys) {
      return;
    }
    if (observed.current === null) {
      observed.current = filingKeys;
      return;
    }
    if (busy !== null) {
      return;
    }
    observed.current = filingKeys;
    interruptBackground();
    load(null, true);
  }, [busy, filingKeys, interruptBackground, load]);
  useEffect(() => {
    load(null);
    const refresh = () => {
      if (document.visibilityState === "visible") {
        load(null, true);
      }
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) {
        refresh();
      }
    };
    document.addEventListener("visibilitychange", refresh);
    const pane = region.current;
    const onClose = (event: Event) => {
      if (event.target instanceof HTMLDetailsElement && !event.target.open) {
        refresh();
      }
    };
    pane?.addEventListener("toggle", onClose, true);
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", restore);
    const timer = window.setInterval(refresh, 60_000);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      pane?.removeEventListener("toggle", onClose, true);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", restore);
      window.clearInterval(timer);
      active.current?.abort();
      active.current = null;
    };
  }, [load, region]);
  const refresh = useCallback(() => {
    if (region.current && focusDecisionDraft(region.current)) {
      return;
    }
    load(null);
  }, [region, load]);
  const more = useCallback(() => {
    if (page?.nextCursor) {
      load(page.nextCursor);
    }
  }, [page?.nextCursor, load]);
  const mark = useCallback(
    async (patch: SetFilingRead, neighbour: HTMLElement | null) => {
      interruptBackground();
      if (active.current) {
        return;
      }
      const controller = new AbortController();
      active.current = controller;
      markingKey.current = `${patch.mandateId}/${patch.accession}`;
      onMarking(true);
      setBusy("mark");
      setNotice("");
      setError(null);
      try {
        await saveReadState(patch, controller.signal);
        if (controller.signal.aborted) {
          return;
        }
        setPage(
          (current) =>
            current && {
              ...current,
              entries: current.entries.flatMap((entry) => {
                if (
                  entry.mandateId !== patch.mandateId ||
                  entry.filing.accession !== patch.accession
                ) {
                  return [entry];
                }
                return scope === "unread" && patch.isRead
                  ? []
                  : [{ ...entry, isRead: patch.isRead }];
              }),
            }
        );
        setNotice(patch.isRead ? "已标为已阅。" : "已加入待阅。");
        if (scope === "unread" && patch.isRead) {
          requestAnimationFrame(() => {
            if (document.activeElement === document.body) {
              const target = neighbour?.isConnected
                ? neighbour
                : (moreButton.current ?? refreshButton.current);
              target?.focus();
            }
          });
        }
      } catch {
        if (!controller.signal.aborted) {
          setError("mark");
        }
      } finally {
        if (active.current === controller) {
          active.current = null;
          markingKey.current = null;
          onMarking(false);
          setBusy(null);
        }
      }
    },
    [interruptBackground, onMarking, scope]
  );
  const busyNow = busy !== null;
  const loadingText =
    busy === "more" || (busy === "read" && page === null)
      ? "正在读取披露…"
      : notice;
  return (
    <>
      <ul className="divide-border divide-y">
        {page?.entries.map((entry) => (
          <FilingInboxRow
            busy={busyNow}
            entry={entry}
            key={inboxEntryKey(entry)}
            mandate={mandates?.find((m) => m.id === entry.mandateId)}
            marking={
              busy === "mark" && markingKey.current === inboxEntryKey(entry)
            }
            onMark={mark}
          />
        ))}
      </ul>
      {page?.entries.length === 0 && !page.nextCursor && (
        <p className="text-muted-foreground py-2 text-sm">
          {scope === "unread" ? "暂无待阅披露。" : "还没有收录的披露。"}
        </p>
      )}
      {error !== null && (
        <p className="text-destructive mt-2 text-sm" role="alert">
          {error === "mark"
            ? "阅读状态未确认，可以再次点击该条记录的标记按钮。"
            : "披露读取失败，请重试。"}
        </p>
      )}
      <div className="mt-1 flex flex-wrap items-center gap-2">
        <Button
          className="min-h-11 px-2"
          disabled={busyNow}
          onClick={refresh}
          ref={refreshButton}
          type="button"
          variant="ghost"
        >
          {error === "read" ? "重试读取" : "刷新收件箱"}
        </Button>
        {Boolean(page?.nextCursor) && (
          <Button
            className="min-h-11"
            disabled={busyNow}
            onClick={more}
            ref={moreButton}
            type="button"
            variant="outline"
          >
            {error === "more" ? "重试加载更多" : "显示更多"}
          </Button>
        )}
        <span aria-live="polite" className="text-muted-foreground text-sm">
          {loadingText}
        </span>
      </div>
    </>
  );
}

export function FilingInbox({ mandates }: { mandates: Mandate[] | null }) {
  const id = useId();
  const [scope, setScope] = useState<FilingInboxScope>("unread");
  const region = useRef<HTMLElement>(null);
  const [marking, setMarking] = useState(false);
  const switchScope = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      if (region.current && focusDecisionDraft(region.current)) {
        return;
      }
      setScope(event.currentTarget.value === "all" ? "all" : "unread");
    },
    []
  );
  return (
    <section
      aria-labelledby={id}
      className="border-border my-4 rounded-lg border px-4 py-3 sm:px-5"
      ref={region}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h2 className="text-lg font-medium" id={id}>
          披露收件箱
        </h2>
        <fieldset
          aria-label="查看范围"
          className="flex gap-1"
          disabled={marking}
        >
          <Button
            aria-pressed={scope === "unread"}
            className="min-h-11"
            onClick={switchScope}
            type="button"
            value="unread"
            variant={scope === "unread" ? "secondary" : "ghost"}
          >
            待阅
          </Button>
          <Button
            aria-pressed={scope === "all"}
            className="min-h-11"
            onClick={switchScope}
            type="button"
            value="all"
            variant={scope === "all" ? "secondary" : "ghost"}
          >
            全部
          </Button>
        </fieldset>
      </div>
      <InboxList
        key={scope}
        mandates={mandates}
        onMarking={setMarking}
        region={region}
        scope={scope}
      />
    </section>
  );
}
