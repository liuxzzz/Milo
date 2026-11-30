"use client";

import {
  type IssuerThesisDirectory,
  issuerThesisDirectorySchema,
} from "@milo/contracts";
import { issuerName } from "@milo/domain";
import {
  type MouseEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { IssuerTarget } from "@/components/issuer-picker";
import { Button } from "@/components/ui/button";

const batch = 4;

export function SavedThesisCompanies({
  onChoose,
}: {
  onChoose: (issuer: IssuerTarget) => void;
}) {
  const [page, setPage] = useState<IssuerThesisDirectory | null>(null);
  const [limit, setLimit] = useState(batch);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const active = useRef<AbortController | null>(null);
  const load = useCallback(async (before: string | null) => {
    if (active.current) {
      return;
    }
    const request = new AbortController();
    active.current = request;
    setPending(true);
    setError(false);
    try {
      const query = before ? `?${new URLSearchParams({ before })}` : "";
      const response = await fetch(`/api/theses${query}`, {
        cache: "no-store",
        signal: request.signal,
      });
      if (!response.ok) {
        throw new Error("directory_read_failed");
      }
      const next = issuerThesisDirectorySchema.parse(await response.json());
      if (!request.signal.aborted) {
        setPage((previous) =>
          before && previous
            ? { ...next, entries: [...previous.entries, ...next.entries] }
            : next
        );
        if (before) {
          setLimit((previous) => previous + batch);
        }
      }
    } catch {
      if (!request.signal.aborted) {
        setError(true);
      }
    } finally {
      if (active.current === request) {
        active.current = null;
        setPending(false);
      }
    }
  }, []);
  useEffect(() => {
    load(null);
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [load]);
  const more = useCallback(() => {
    if (page && page.entries.length > limit) {
      setLimit((previous) => previous + batch);
      return;
    }
    load(page?.nextCursor ?? null);
  }, [limit, load, page]);
  const choose = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      const entry = page?.entries[Number(event.currentTarget.value)];
      if (entry) {
        onChoose({ source: entry.source, issuerId: entry.issuerId });
      }
    },
    [onChoose, page]
  );
  const hasMore = Boolean(
    page && (page.entries.length > limit || page.nextCursor)
  );
  if (!(pending || error || page?.entries.length)) {
    return null;
  }
  return (
    <div className="mt-3 min-w-0">
      <h3 className="text-sm font-medium">写过投资理由的公司</h3>
      <ul className="flex flex-wrap gap-x-2">
        {page?.entries.slice(0, limit).map((entry, index) => (
          <li key={`${entry.source}:${entry.issuerId}`}>
            <Button
              className="h-auto min-h-11 max-w-full whitespace-normal underline underline-offset-4"
              onClick={choose}
              type="button"
              value={index}
              variant="link"
            >
              {issuerName(entry)}
            </Button>
          </li>
        ))}
      </ul>
      <p
        aria-live="polite"
        className="text-muted-foreground mt-1 text-sm empty:hidden"
      >
        {pending ? "正在读取公司目录…" : ""}
      </p>
      {error ? (
        <p className="text-destructive text-sm" role="alert">
          未能读取公司目录。也可以在下方直接选择公司。
        </p>
      ) : null}
      {hasMore || error ? (
        <Button
          className="min-h-11"
          disabled={pending}
          onClick={more}
          type="button"
          variant="outline"
        >
          {error ? "重试读取目录" : "显示更多公司"}
        </Button>
      ) : null}
    </div>
  );
}
