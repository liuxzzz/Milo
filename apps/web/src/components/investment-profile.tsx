"use client";

import {
  filingPreferences,
  type InvestmentProfileSnapshot,
  investmentProfileSchema,
  replaceFilingPreferences,
} from "@milo/contracts";
import {
  type FormEvent,
  type ToggleEvent,
  useCallback,
  useId,
  useState,
} from "react";
import { Button } from "@/components/ui/button";

const profileUrl = "/api/investment-profile";
const fieldClass =
  "border-input bg-background focus-visible:outline-ring mt-1.5 block min-h-12 w-full rounded-lg border px-3 py-2 text-base focus-visible:outline-2 focus-visible:outline-offset-2";

export function InvestmentProfile() {
  const id = useId();
  const [snapshot, setSnapshot] = useState<InvestmentProfileSnapshot | null>(
    null
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [conflict, setConflict] = useState(false);
  const load = useCallback(async () => {
    setPending(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(profileUrl, { cache: "no-store" });
      if (!response.ok) {
        throw new Error("Unable to access investment profile.");
      }
      setSnapshot(investmentProfileSchema.parse(await response.json()));
      setConflict(false);
    } catch {
      setError("未能读取投资原则。请检查 Milo 连接后重试。");
    } finally {
      setPending(false);
    }
  }, []);
  const toggle = useCallback(
    (event: ToggleEvent<HTMLDetailsElement>) => {
      if (event.currentTarget.open && snapshot === null && !pending) {
        load();
      }
    },
    [load, pending, snapshot]
  );
  const save = useCallback(
    async (research: ReturnType<typeof filingPreferences>) => {
      if (!snapshot || pending || conflict) {
        return;
      }
      setPending(true);
      setError("");
      setNotice("");
      try {
        const response = await fetch(profileUrl, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            profile: replaceFilingPreferences(snapshot.profile, research),
            expectedRevision: snapshot.revision,
          }),
        });
        if (response.status === 409) {
          setConflict(true);
          setError("投资原则已在其他设备更新。载入最新版会替换这里的草稿。");
          return;
        }
        if (!response.ok) {
          throw new Error("Unable to access investment profile.");
        }
        setSnapshot(investmentProfileSchema.parse(await response.json()));
        setNotice(
          research
            ? "已保存，下次检查时生效。"
            : "已清除，后续检查将仅使用委托要求。"
        );
      } catch {
        setError("保存结果尚未确认。请检查连接后重试。");
      } finally {
        setPending(false);
      }
    },
    [conflict, pending, snapshot]
  );
  const submit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const horizon = String(form.get("horizon") ?? "").trim();
      const criteria = String(form.get("criteria") ?? "").trim();
      save(horizon || criteria ? { horizon, criteria } : null);
    },
    [save]
  );
  const clear = useCallback(() => save(null), [save]);
  const status = pending ? "正在同步…" : notice;
  return (
    <details className="border-border border-b py-2" onToggle={toggle}>
      <summary className="focus-visible:outline-ring min-h-12 cursor-pointer content-center rounded-sm text-base font-medium focus-visible:outline-2 focus-visible:outline-offset-2">
        我的投资原则
      </summary>
      <p className="text-muted-foreground mt-2 text-sm leading-6">
        可选。在委托里写「按我的投资原则核对」，Milo
        会在本机参考你的研究标准。委托里点名的指标优先。
      </p>
      {snapshot !== null && (
        <form
          className="my-4"
          key={snapshot.revision ?? "empty"}
          onSubmit={submit}
        >
          <fieldset
            className="grid min-w-0 gap-4"
            disabled={pending || conflict}
          >
            <div>
              <label className="text-sm font-medium" htmlFor={`${id}-horizon`}>
                投资期限
              </label>
              <input
                className={fieldClass}
                defaultValue={snapshot.profile?.horizon ?? ""}
                id={`${id}-horizon`}
                maxLength={240}
                name="horizon"
                type="text"
              />
            </div>
            <div>
              <label className="text-sm font-medium" htmlFor={`${id}-criteria`}>
                我的研究标准
              </label>
              <textarea
                className={fieldClass}
                defaultValue={snapshot.profile?.criteria ?? ""}
                id={`${id}-criteria`}
                maxLength={2000}
                name="criteria"
                rows={3}
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button className="min-h-12" type="submit">
                保存投资原则
              </Button>
              {filingPreferences(snapshot.profile) !== null && (
                <Button
                  className="min-h-12"
                  onClick={clear}
                  type="button"
                  variant="ghost"
                >
                  清除期限和原则
                </Button>
              )}
            </div>
          </fieldset>
        </form>
      )}
      {error.length > 0 && (
        <p className="text-destructive my-2 text-sm" role="alert">
          {error}
        </p>
      )}
      {error.length > 0 && (!snapshot || conflict) && (
        <Button
          className="min-h-12"
          disabled={pending}
          onClick={load}
          type="button"
          variant="outline"
        >
          {conflict ? "载入最新版" : "重新读取"}
        </Button>
      )}
      <p aria-live="polite" className="text-muted-foreground text-sm leading-6">
        {status}
      </p>
    </details>
  );
}
