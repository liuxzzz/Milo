"use client";

import { investigationActions } from "@milo/contracts";
import { type MouseEvent, useCallback, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import type { InvestigationAction } from "./investigation-ui";

export function InvestigationEvidence({
  action,
}: {
  action: InvestigationAction | undefined;
}) {
  const card = useRef<HTMLElement>(null);
  const id = action?.scope ? action.messageId : undefined;
  useEffect(() => {
    if (!id) {
      return;
    }
    // Long reports should open on the findings, including on narrow screens.
    const frame = requestAnimationFrame(() => {
      const start = card.current?.closest("[data-investigation-answer]");
      if (start && start.getBoundingClientRect().top < 0) {
        start.scrollIntoView({ block: "start", behavior: "instant" });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [id]);
  const run = useCallback(
    (event: MouseEvent<HTMLButtonElement>) =>
      action?.ask(event.currentTarget.value),
    [action]
  );
  if (!action) {
    return null;
  }
  const { scope } = action;
  if (!scope) {
    return (
      <Button
        className="mt-3 min-h-11"
        onClick={run}
        type="button"
        value="返回综合复盘"
        variant="secondary"
      >
        返回综合复盘
      </Button>
    );
  }
  const options = investigationActions(scope);
  const owners = [...new Set(options.map((a) => a.account))];
  const back = scope.offset > 0;
  const more = scope.offset + scope.page.length < scope.count;
  if (!(options.length || back || more)) {
    return null;
  }
  return (
    <section
      aria-label="复盘依据"
      className="mt-4 space-y-3 border-t pt-3 text-sm"
      ref={card}
    >
      <h4 className="font-medium">核对复盘依据</h4>
      {owners.map((account) => {
        const label = account ? `账户 ${account}` : "全部账户";
        const group = options.filter((a) => a.account === account);
        const links = (
          <div className="flex flex-wrap gap-1.5 pb-1">
            {group.map((a) => (
              <Button
                aria-label={`${label}的${a.label}`}
                className="min-h-11 px-3 text-[13px]"
                key={a.source}
                onClick={run}
                type="button"
                value={a.question}
                variant="secondary"
              >
                {a.label}
              </Button>
            ))}
          </div>
        );
        if (scope.page.length > 1 && account !== undefined) {
          return (
            <details className="border-b" key={label}>
              <summary className="focus-visible:outline-ring cursor-pointer rounded-sm py-3 text-sm focus-visible:outline-2">
                {label}{" "}
                <span className="text-muted-foreground ml-2 text-xs">
                  {group.length} 项依据
                </span>
              </summary>
              {links}
            </details>
          );
        }
        return (
          <fieldset className="min-w-0" key={label}>
            <legend className="text-muted-foreground mb-1.5 text-xs">
              {label}
            </legend>
            {links}
          </fieldset>
        );
      })}
      {Boolean(back || more) && (
        <div className="flex flex-wrap gap-2">
          {back && (
            <Button
              className="min-h-11"
              onClick={run}
              type="button"
              value="上一页"
              variant="outline"
            >
              上一页账户
            </Button>
          )}
          {more && (
            <Button
              className="min-h-11"
              onClick={run}
              type="button"
              value="下一页"
              variant="outline"
            >
              下一页账户
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
