"use client";

import type { InvestmentPreferences } from "@milo/contracts";
import { holdingLimitPercent } from "@milo/domain";
import {
  type ChangeEvent,
  type FormEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { habitRuleHint } from "./habits-ui";
import {
  type MemoryEdit,
  memoryRules,
  planMemoryEdit,
} from "./personal-memory";

type Profile = InvestmentPreferences | null;

function description(profile: Profile, edit: MemoryEdit) {
  if (edit.kind === "clear") {
    const horizon = profile?.horizon ? "投资期限和 " : "";
    const count = memoryRules(profile).length;
    return {
      title: "清空个人记忆",
      previous: count ? `${horizon}${count} 条投资原则` : "投资期限",
    };
  }
  if (edit.kind === "add") {
    return { title: "新增投资原则", previous: null };
  }
  if (edit.kind === "horizon" || edit.kind === "clear-horizon") {
    return {
      title: edit.kind === "horizon" ? "投资期限" : "删除投资期限",
      previous: profile?.horizon,
    };
  }
  const action = edit.kind === "remove" ? "删除" : "修改";
  return {
    title: `${action}投资原则 M${edit.number}`,
    previous: memoryRules(profile)[edit.number - 1],
  };
}

function fieldOptions(edit: MemoryEdit) {
  return edit.kind === "horizon"
    ? { label: "打算持有多久？", example: "例如，至少 5 年", rows: 2, max: 240 }
    : {
        label: "要记住的原则",
        example: "例如，优先核对毛利率和经营现金流",
        rows: 3,
        max: 2000,
      };
}

export function MemoryEditor({
  profile,
  edit,
  cancel,
  save,
}: {
  profile: Profile;
  edit: MemoryEdit;
  cancel: () => void;
  save: (next: Profile) => Promise<void>;
}) {
  const id = useId();
  const field = fieldOptions(edit);
  const update = useCallback((event: ChangeEvent<HTMLTextAreaElement>) => {
    setValue(event.currentTarget.value);
    setError("");
  }, []);
  const [value, setValue] = useState("value" in edit ? edit.value : "");
  const [error, setError] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    (input.current ?? cancelButton.current)?.focus();
  }, []);
  const { title, previous } = description(profile, edit);
  const removing = !("value" in edit);
  const horizon = edit.kind === "horizon";
  const limit = horizon ? null : holdingLimitPercent(value.trim());
  const hint = horizon ? null : habitRuleHint(value);
  const submit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const plan = planMemoryEdit(
        profile,
        "value" in edit ? { ...edit, value } : edit
      );
      if ("error" in plan) {
        setError(plan.error);
        return;
      }
      setError("");
      void save(plan.profile);
    },
    [edit, profile, save, value]
  );
  return (
    <form aria-label={title} className="min-w-0 space-y-4" onSubmit={submit}>
      <h3 className="font-medium">{title}</h3>
      {previous ? (
        <div className="bg-secondary min-w-0 space-y-1 rounded-lg p-3 text-sm">
          <p className="text-muted-foreground text-xs">
            {removing ? "即将删除" : "当前内容"}
          </p>
          <p className="leading-6 wrap-anywhere whitespace-pre-wrap" dir="auto">
            {previous}
          </p>
        </div>
      ) : null}
      {removing ? (
        <p className="text-muted-foreground text-sm leading-6">
          确认后无法撤销。之后的核对将不再使用已删除的内容。已有委托、持有理由、判断和历史回答会保留。
        </p>
      ) : (
        <div className="space-y-2">
          <label className="block text-sm" htmlFor={id}>
            {field.label}
          </label>
          <textarea
            aria-describedby={horizon ? undefined : `${id}-hint`}
            className="bg-sheet focus-visible:outline-ring block min-h-16 w-full resize-y rounded-lg border px-3 py-2 text-base leading-6 focus-visible:outline-2"
            id={id}
            maxLength={field.max}
            onChange={update}
            placeholder={field.example}
            ref={input}
            required
            rows={field.rows}
            value={value}
          />
          {horizon ? null : (
            <p
              className="text-muted-foreground text-[13px] leading-5"
              id={`${id}-hint`}
            >
              {limit
                ? `保存后，可用同花顺快照核对单项持仓是否超过 ${limit}%。`
                : (hint ??
                  "每次只写一条。持仓上限可写「单只持仓占比不超过 20%」。交易原则可写「每日交易不超过3笔」「每月交易不超过10笔」或「同一证券同日不双向交易」。")}
            </p>
          )}
        </div>
      )}
      {error.length > 0 && (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          className="min-h-11"
          onClick={cancel}
          ref={cancelButton}
          type="button"
          variant="outline"
        >
          取消
        </Button>
        <Button
          className="min-h-11"
          type="submit"
          variant={removing ? "destructive" : "default"}
        >
          {removing ? "确认删除" : "确认保存"}
        </Button>
      </div>
    </form>
  );
}
