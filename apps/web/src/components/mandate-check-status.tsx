"use client";

import type { Mandate } from "@milo/contracts";
import { useCallback, useRef } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type RetryCheck = (
  id: string,
  expectedNextCheckAt: string
) => Promise<void>;

function filingStatus(mandate: Mandate, needsConfiguration: boolean) {
  if (needsConfiguration) {
    return "请先在主机配置 SEC_USER_AGENT，再按原启动方式启动 Milo，以便检查美国 SEC 的披露。";
  }
  if (mandate.retryState === "queued") {
    return "重试已排队，正在等待主机开始检查。";
  }
  if (mandate.retryState === "checking") {
    return "正在重新检查披露。";
  }
  if (mandate.retryState === "scheduled") {
    return "上次检查失败，已安排下一次重试。";
  }
  if (mandate.lastCheckFailed) {
    return "上次检查失败。";
  }
  if (mandate.checkedAt && typeof mandate.lastCheckNewCount === "number") {
    return mandate.lastCheckNewCount === 0
      ? "上次检查完成，没有新披露。"
      : `上次检查新收录 ${mandate.lastCheckNewCount} 份披露。`;
  }
  if (mandate.checkedAt) {
    return "上次成功检查的新增数量未记录。";
  }
  if (mandate.status === "active") {
    return "尚未收到首次检查结果。请保持主机运行，稍后可以点「刷新委托」查看。";
  }
  return mandate.findings.length ? null : "还没有收录的披露。";
}

export function MandateCheckStatus({
  mandate,
  secConfigured,
  onRetry,
  busy,
  submitting,
}: {
  mandate: Mandate;
  secConfigured: boolean | null;
  onRetry: RetryCheck;
  busy: boolean;
  submitting: boolean;
}) {
  const statusRef = useRef<HTMLParagraphElement>(null);
  const retryButton = useRef<HTMLButtonElement | null>(null);
  const attachButton = useCallback((node: HTMLButtonElement | null) => {
    if (
      !node &&
      retryButton.current &&
      document.activeElement === retryButton.current
    ) {
      statusRef.current?.focus({ preventScroll: true });
    }
    retryButton.current = node;
  }, []);
  const retry = useCallback(() => {
    if (!busy && mandate.nextCheckAt) {
      return onRetry(mandate.id, mandate.nextCheckAt);
    }
  }, [busy, mandate.id, mandate.nextCheckAt, onRetry]);
  const needsConfiguration =
    mandate.status === "active" &&
    mandate.source === "sec" &&
    secConfigured === false;
  const status = submitting
    ? "正在提交重试请求…"
    : filingStatus(mandate, needsConfiguration);
  const canRetry =
    !needsConfiguration &&
    mandate.status === "active" &&
    mandate.retryState === "scheduled" &&
    mandate.nextCheckAt !== null;
  return (
    <>
      <p
        className={cn(
          "text-muted-foreground rounded-sm text-sm empty:hidden focus-visible:outline-2",
          mandate.lastCheckFailed &&
            !submitting &&
            mandate.retryState === "scheduled" &&
            !needsConfiguration &&
            "text-destructive"
        )}
        ref={statusRef}
        role="status"
        tabIndex={-1}
      >
        {status}
      </p>
      {canRetry ? (
        <Button
          aria-disabled={busy}
          className="mt-2 min-h-11 aria-disabled:opacity-50"
          onClick={retry}
          ref={attachButton}
          type="button"
          variant="outline"
        >
          立即重试
        </Button>
      ) : null}
    </>
  );
}
