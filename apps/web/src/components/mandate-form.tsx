"use client";

import type { CreateMandate } from "@milo/contracts";
import type { ChangeEvent, FormEvent } from "react";
import { useCallback, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

const issuers = [
  { cik: "0001046179", name: "台积电（TSM）" },
  { cik: "0001045810", name: "英伟达（NVDA）" },
  { cik: "0000320193", name: "苹果（AAPL）" },
];

export function issuerName(cik: string) {
  return issuers.find((issuer) => issuer.cik === cik.padStart(10, "0"))?.name;
}

const fieldClass =
  "border-input bg-background focus-visible:outline-ring mt-1.5 block min-h-12 w-full min-w-0 rounded-lg border px-3 py-2 text-base focus-visible:outline-2 focus-visible:outline-offset-2";

interface FormProps {
  error: string | null;
  onCancel: () => void;
  onCreate: (draft: CreateMandate) => Promise<void>;
  pending: string | null;
}

export function MandateForm({ pending, error, onCancel, onCreate }: FormProps) {
  const baseId = useId();
  const [issuer, setIssuer] = useState("");
  const lastRequest = useRef<{ fields: string; id: string } | null>(null);
  const [validation, setValidation] = useState<string | null>(null);

  const selectIssuer = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => setIssuer(event.target.value),
    []
  );
  const submit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const cik =
        issuer === "other" ? String(form.get("cik") ?? "").trim() : issuer;
      const question = String(form.get("question") ?? "").trim();
      const cadence = form.get("cadence") === "daily" ? "daily" : "weekly";
      if (!question || Number(cik) === 0) {
        setValidation("请填写有效的公司 CIK 与跟踪问题。");
        return;
      }
      if (!globalThis.crypto?.randomUUID) {
        setValidation("请通过本机地址或已配对的 HTTPS 地址打开 Milo。");
        return;
      }
      setValidation(null);
      const fields = JSON.stringify([cik, question, cadence]);
      if (lastRequest.current?.fields !== fields) {
        lastRequest.current = { fields, id: globalThis.crypto.randomUUID() };
      }
      await onCreate({
        cik,
        question,
        cadence,
        requestId: lastRequest.current.id,
      });
    },
    [issuer, onCreate]
  );

  return (
    <form
      aria-labelledby={`${baseId}-title`}
      className="bg-secondary/50 border-border rounded-xl border p-4 sm:p-6"
      onSubmit={submit}
    >
      <h2 className="text-lg font-medium" id={`${baseId}-title`}>
        新建委托
      </h2>
      <p className="text-muted-foreground mt-1 text-sm leading-6">
        选择向美国 SEC 披露信息的公司，写下你想持续核对的问题。
      </p>
      <fieldset className="mt-4 grid min-w-0 gap-4" disabled={pending !== null}>
        <div>
          <label className="text-sm font-medium" htmlFor={`${baseId}-issuer`}>
            跟踪公司
          </label>
          <select
            className={fieldClass}
            id={`${baseId}-issuer`}
            onChange={selectIssuer}
            required
            value={issuer}
          >
            <option disabled value="">
              选择公司
            </option>
            {issuers.map((item) => (
              <option key={item.cik} value={item.cik}>
                {item.name}
              </option>
            ))}
            <option value="other">其他公司（输入 SEC CIK）</option>
          </select>
        </div>
        {issuer === "other" && (
          <div>
            <label className="text-sm font-medium" htmlFor={`${baseId}-cik`}>
              公司 CIK 编号
            </label>
            <input
              aria-describedby={`${baseId}-cik-help`}
              className={fieldClass}
              id={`${baseId}-cik`}
              inputMode="numeric"
              maxLength={10}
              name="cik"
              pattern="[0-9]{1,10}"
              required
              type="text"
            />
            <p
              className="text-muted-foreground text-sm leading-6"
              id={`${baseId}-cik-help`}
            >
              填写 1–10 位数字。
              <a
                className="inline-flex min-h-11 items-center underline underline-offset-4"
                href="https://www.sec.gov/search-filings/cik-lookup"
                rel="noreferrer"
                target="_blank"
              >
                到 SEC 查询公司 CIK ↗
              </a>
            </p>
          </div>
        )}
        <div>
          <label className="text-sm font-medium" htmlFor={`${baseId}-question`}>
            想核对的投资判断或问题
          </label>
          <textarea
            className={fieldClass}
            id={`${baseId}-question`}
            maxLength={2000}
            name="question"
            placeholder="例如：下次财报里，库存增速有没有低于收入增速？"
            required
            rows={3}
          />
        </div>
        <div>
          <label className="text-sm font-medium" htmlFor={`${baseId}-cadence`}>
            检查新披露的频率
          </label>
          <select
            className={fieldClass}
            defaultValue="weekly"
            id={`${baseId}-cadence`}
            name="cadence"
          >
            <option value="weekly">每周</option>
            <option value="daily">每天</option>
          </select>
        </div>
      </fieldset>
      {(validation !== null || error !== null) && (
        <p className="text-destructive mt-3 text-sm" role="alert">
          {validation ?? error}
        </p>
      )}
      <div className="mt-5 flex flex-wrap gap-2">
        <Button className="min-h-12" disabled={pending !== null} type="submit">
          {pending === "create" ? "正在保存…" : "保存委托"}
        </Button>
        <Button
          className="min-h-12"
          disabled={pending !== null}
          onClick={onCancel}
          type="button"
          variant="ghost"
        >
          取消
        </Button>
      </div>
    </form>
  );
}
