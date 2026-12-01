"use client";

import { Download, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useEffect, useState } from "react";
import { LedgerHoldings } from "@/components/ledger-holdings";
import { Button } from "@/components/ui/button";

export function HoldingsSnapshotEntry() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const outcome = new URL(window.location.href).searchParams.get("ledger");
    if (outcome === "connected" || outcome === "error") {
      setOpen(true);
    }
  }, []);
  return (
    <Dialog.Root onOpenChange={setOpen} open={open}>
      <Dialog.Trigger asChild>
        <Button className="ml-auto min-h-11" type="button" variant="outline">
          <Download aria-hidden="true" />
          导入持仓快照
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/35" />
        <Dialog.Content className="bg-background border-border fixed top-1/2 left-1/2 z-50 max-h-[85dvh] w-[min(28rem,calc(100%-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border p-5 shadow-lg sm:p-6">
          <div className="flex items-center justify-between gap-3">
            <Dialog.Title className="text-lg font-semibold">
              导入持仓快照
            </Dialog.Title>
            <Dialog.Close asChild>
              <Button
                aria-label="关闭导入窗口"
                className="size-11"
                size="icon"
                type="button"
                variant="ghost"
              >
                <X aria-hidden="true" />
              </Button>
            </Dialog.Close>
          </div>
          <Dialog.Description className="text-muted-foreground mb-5 text-sm">
            从同花顺投资记账本读取当前持仓，更新本机快照。
          </Dialog.Description>
          <LedgerHoldings compact />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
