"use client";

import type { FilingInboxEntry, Mandate, SetFilingRead } from "@milo/contracts";
import { issuerName } from "@milo/domain";
import { useCallback, useRef } from "react";
import { focusDecisionDraft } from "@/components/filing-decision-state";
import { FilingEvidence } from "@/components/filing-evidence";
import { Button } from "@/components/ui/button";

const dateFormat = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "medium",
  timeStyle: "short",
});
function readLabel(value: boolean | null) {
  if (value === null) {
    return "未记录阅读状态";
  }
  return value ? "已阅" : "待阅";
}
export function inboxEntryKey(entry: FilingInboxEntry) {
  return `${entry.mandateId}/${entry.filing.accession}`;
}

export function FilingInboxRow({
  entry,
  mandate,
  busy,
  onMark,
  marking,
}: {
  entry: FilingInboxEntry;
  mandate?: Mandate | undefined;
  busy: boolean;
  marking: boolean;
  onMark: (
    patch: SetFilingRead,
    neighbour: HTMLElement | null
  ) => Promise<void>;
}) {
  const row = useRef<HTMLLIElement>(null);
  const { filing, collectedAt, isRead } = entry;
  const current = mandate?.findings.find(
    (item) => item.accession === filing.accession
  )?.latestDecision;
  const evidence =
    current &&
    (!filing.latestDecision ||
      current.createdAt > filing.latestDecision.createdAt)
      ? { ...filing, latestDecision: current }
      : filing;
  const mark = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      if (row.current && focusDecisionDraft(row.current)) {
        return;
      }
      const sibling =
        row.current?.nextElementSibling ?? row.current?.previousElementSibling;
      onMark(
        {
          mandateId: entry.mandateId,
          accession: filing.accession,
          isRead: event.currentTarget.value === "read",
        },
        sibling?.querySelector<HTMLElement>("summary") ?? null
      );
    },
    [entry.mandateId, filing.accession, onMark]
  );
  return (
    <li className="min-w-0 py-2" ref={row}>
      <details>
        <summary className="focus-visible:outline-ring min-h-11 cursor-pointer rounded-sm py-1 text-sm leading-6 focus-visible:outline-2">
          <span className="font-medium">{issuerName(entry)}</span>
          <span className="text-muted-foreground ml-2">
            {collectedAt ? (
              <time dateTime={collectedAt}>
                {dateFormat.format(new Date(collectedAt))} 收录
              </time>
            ) : (
              "升级前收录"
            )}
          </span>
          <span className="mt-0.5 line-clamp-2 text-sm font-medium wrap-anywhere">
            <time dateTime={filing.filedOn}>{filing.filedOn}</time> 发布 ·{" "}
            {filing.title}
          </span>
          {Boolean(filing.questionAtReview) && (
            <span className="text-muted-foreground line-clamp-2 wrap-anywhere">
              {filing.questionAtReview}
            </span>
          )}
        </summary>
        <fieldset
          className="border-border mt-2 min-w-0 border-l-2 pl-3"
          disabled={marking}
        >
          <legend className="sr-only">披露详情</legend>
          <FilingEvidence filing={evidence} mandate={mandate} />
        </fieldset>
      </details>
      <div className="flex flex-wrap items-center gap-x-3 text-sm">
        <span className="text-muted-foreground">{readLabel(isRead)}</span>
        {isRead !== true && (
          <Button
            className="min-h-11 px-2"
            disabled={busy}
            onClick={mark}
            type="button"
            value="read"
            variant="link"
          >
            标为已阅
          </Button>
        )}
        {isRead !== false && (
          <Button
            className="min-h-11 px-2"
            disabled={busy}
            onClick={mark}
            type="button"
            value="unread"
            variant="link"
          >
            {isRead === null ? "加入待阅" : "转为待阅"}
          </Button>
        )}
      </div>
    </li>
  );
}
