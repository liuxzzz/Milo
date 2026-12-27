"use client";

import type { CreateMandate } from "@milo/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { MandateForm } from "@/components/mandate-form";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  type FilingCompany,
  holdingMandateContext,
  saveHoldingMandate,
} from "./holding-filings-ui";

export function HoldingMandateDialog({
  company,
  secConfigured,
}: {
  company: FilingCompany;
  secConfigured: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const context = holdingMandateContext(company);
  const title = useRef<HTMLHeadingElement>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const toggle = useCallback((next: boolean) => {
    if (active.current) {
      return;
    }
    setError(null);
    setOpen(next);
  }, []);
  const close = useCallback(() => toggle(false), [toggle]);
  const save = useCallback(async (draft: CreateMandate) => {
    if (active.current) {
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setError(null);
    setPending(true);
    const result = await saveHoldingMandate(draft, controller.signal);
    if (controller.signal.aborted) {
      return;
    }
    active.current = null;
    setPending(false);
    if ("error" in result) {
      setError(result.error);
    } else {
      setSaved(result.name);
      setOpen(false);
    }
  }, []);
  return (
    <>
      <Dialog onOpenChange={toggle} open={open}>
        <DialogTrigger asChild>
          <Button className="min-h-11 text-[13px]" type="button">
            新建委托
          </Button>
        </DialogTrigger>
        <DialogContent
          className="max-h-[90dvh] grid-cols-[minmax(0,1fr)] overflow-y-auto rounded-xl p-3 wrap-anywhere sm:p-5 [&_fieldset]:grid-cols-[minmax(0,1fr)] [&_fieldset>div]:min-w-0"
          showCloseButton={!pending}
        >
          <DialogTitle className="sr-only">新建财报跟踪委托</DialogTitle>
          <DialogDescription className="pr-10 text-[13px] leading-5">
            请确认公司、问题和检查频率。更换跟踪公司不会改变这笔持仓的匹配结果。
          </DialogDescription>
          <MandateForm
            context={context}
            error={error}
            existingDraft={false}
            onCancel={close}
            onCreate={save}
            pending={pending ? "create" : null}
            secConfigured={secConfigured}
            titleRef={title}
          />
        </DialogContent>
      </Dialog>
      {saved !== null && (
        <p className="text-success w-full text-[13px] leading-5" role="status">
          已保存{saved}的委托。
          {saved === context.name
            ? "点「刷新财报」重读本机记录。"
            : "这项委托跟踪的是另一家公司，当前持仓匹配保持不变。"}
        </p>
      )}
    </>
  );
}
