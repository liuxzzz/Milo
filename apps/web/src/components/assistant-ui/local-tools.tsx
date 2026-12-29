"use client";

import { NotebookPen } from "lucide-react";
import dynamic from "next/dynamic";
import { useCallback } from "react";
import { Button } from "@/components/ui/button";
import { PeriodicButton, usePeriodicInbox } from "./periodic-inbox";
import type { PeriodicLinks } from "./periodic-report";

const MemoryDialog = dynamic(() =>
  import("./memory-dialog").then((module) => module.MemoryDialog)
);
const PeriodicDialog = dynamic(() =>
  import("./periodic-dialog").then((module) => module.PeriodicDialog)
);

export interface LocalPanel {
  command: string;
  kind: "memory" | "periodic";
}

export function LocalTools({
  panel,
  onChange,
  onReview,
  onSync,
}: PeriodicLinks & {
  panel: LocalPanel | null;
  onChange: (panel: LocalPanel | null) => void;
}) {
  const { unread, failed, refresh } = usePeriodicInbox();
  const memory = useCallback(
    () => onChange({ kind: "memory", command: "" }),
    [onChange]
  );
  const periodic = useCallback(
    () => onChange({ kind: "periodic", command: "" }),
    [onChange]
  );
  const close = useCallback(() => onChange(null), [onChange]);

  return (
    <>
      <Button
        aria-haspopup="dialog"
        aria-label="个人记忆"
        className="text-muted-foreground min-h-11 min-w-11 gap-1.5 text-[13px] font-normal has-[>svg]:px-2"
        onClick={memory}
        title="个人记忆"
        type="button"
        variant="ghost"
      >
        <NotebookPen aria-hidden />
        个人记忆
      </Button>
      <PeriodicButton failed={failed} onOpen={periodic} unread={unread} />
      {panel?.kind === "memory" && (
        <MemoryDialog command={panel.command} onClose={close} />
      )}
      {panel?.kind === "periodic" && (
        <PeriodicDialog
          command={panel.command}
          onClose={close}
          onReview={onReview}
          onSync={onSync}
          onUpdate={refresh}
        />
      )}
    </>
  );
}
