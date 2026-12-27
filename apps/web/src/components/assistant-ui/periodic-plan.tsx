"use client";

import type {
  PeriodicCadence,
  PeriodicPlan,
  SavePeriodicPlan,
} from "@milo/contracts";
import { ChevronRight } from "lucide-react";
import { type MouseEvent, useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  alertLabels,
  periodicTime,
  planChanged,
  planDraft,
  planDue,
  planLabels,
  times,
} from "./periodic-ui";

export function PlanSummary({
  cadence,
  plans,
  onEdit,
}: {
  cadence: PeriodicCadence;
  plans: PeriodicPlan[];
  onEdit: (cadence: PeriodicCadence) => void;
}) {
  const current = plans.find((plan) => plan.cadence === cadence);
  const edit = useCallback(() => onEdit(cadence), [cadence, onEdit]);
  return (
    <Button
      className="h-auto min-h-14 w-full justify-between gap-2 px-2 py-2.5 text-left font-normal whitespace-normal has-[>svg]:px-2"
      onClick={edit}
      type="button"
      variant="ghost"
    >
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center justify-between gap-x-2">
          <span className="font-medium">{planLabels[cadence]}</span>
          {current?.enabled === true ? (
            <span className="text-success text-[13px]">
              已开启 · {alertLabels[current.alertMode]}
            </span>
          ) : (
            <span className="text-muted-foreground text-[13px]">已关闭</span>
          )}
        </span>
        {typeof current?.nextDueAt === "string" && (
          <span className="text-muted-foreground block text-xs leading-5">
            {planDue(current) ? "已到期，等待主机检查" : "下次到期"}{" "}
            <time dateTime={current.nextDueAt}>
              {periodicTime(current.nextDueAt)}
            </time>
          </span>
        )}
      </span>
      <ChevronRight aria-hidden className="text-muted-foreground size-4" />
    </Button>
  );
}

export function PlanEditor({
  initial,
  plans,
  onCancel,
  onSave,
}: {
  initial: SavePeriodicPlan;
  plans: PeriodicPlan[];
  onCancel: () => void;
  onSave: (draft: SavePeriodicPlan) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const { enabled, cadence, alertMode } = draft;
  const toggle = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    const next = event.currentTarget.value === "on";
    setDraft((current) => ({ ...current, enabled: next }));
  }, []);
  const choose = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    const mode = event.currentTarget.value;
    if (mode === "all" || mode === "deviations") {
      setDraft((current) => ({ ...current, alertMode: mode }));
    }
  }, []);
  const confirm = useCallback(() => {
    // The reminder choices are hidden when disabling. Keep the last saved mode.
    const saved = planDraft(cadence, plans);
    onSave(enabled ? draft : { ...draft, alertMode: saved.alertMode });
  }, [cadence, draft, enabled, onSave, plans]);
  const changed = planChanged(draft, plans);
  const unchanged = draft.expectedRevision
    ? "当前设置与已保存的计划一致。"
    : "默认关闭。开启前请确认提醒范围。";
  const hint = changed ? "确认后只更新这项计划，已有报告保留。" : unchanged;
  return (
    <section aria-label={planLabels[cadence]} className="min-w-0 space-y-4">
      <div>
        <h3 className="font-medium">{planLabels[cadence]}</h3>
        <p className="text-muted-foreground mt-1 text-[13px] leading-5">
          北京时间{times[cadence]}，复盘
          {cadence === "weekly" ? "上周一到上周日" : "上个自然月"}
          。首次开启或恢复时先查最近已到期的一期，主机重启后补查停机期间到期的报告。
        </p>
      </div>
      <fieldset>
        <legend className="mb-2 text-sm">计划状态</legend>
        <div className="grid grid-cols-2 gap-2">
          <Button
            aria-label={`开启${planLabels[cadence]}`}
            aria-pressed={enabled}
            className="min-h-11"
            onClick={toggle}
            type="button"
            value="on"
            variant={enabled ? "default" : "secondary"}
          >
            开启
          </Button>
          <Button
            aria-label={`关闭${planLabels[cadence]}`}
            aria-pressed={!enabled}
            className="min-h-11"
            onClick={toggle}
            type="button"
            value="off"
            variant={enabled ? "secondary" : "default"}
          >
            关闭
          </Button>
        </div>
      </fieldset>
      {enabled === true && (
        <fieldset>
          <legend className="mb-2 text-sm">何时提醒</legend>
          <div className="grid grid-cols-2 gap-2">
            {(["all", "deviations"] as const).map((mode) => (
              <Button
                aria-pressed={alertMode === mode}
                className="h-auto min-h-11 px-1 whitespace-normal"
                key={mode}
                onClick={choose}
                type="button"
                value={mode}
                variant={mode === alertMode ? "default" : "secondary"}
              >
                {alertLabels[mode]}
              </Button>
            ))}
          </div>
          <p className="text-muted-foreground mt-2 text-[13px] leading-5">
            选择「仅原则偏差」时，每期照常生成，有偏差才提醒。缺少月报时，两种设置都会提醒你手动同步。
          </p>
        </fieldset>
      )}
      <p className="text-muted-foreground text-[13px] leading-5" role="status">
        {hint}
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          className="min-h-11"
          onClick={onCancel}
          type="button"
          variant="outline"
        >
          取消
        </Button>
        <Button
          className="min-h-11"
          disabled={!changed}
          onClick={confirm}
          type="button"
        >
          {enabled ? "确认保存" : "确认关闭"}
        </Button>
      </div>
    </section>
  );
}
