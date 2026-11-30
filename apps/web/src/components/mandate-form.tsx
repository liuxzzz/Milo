"use client";

import type { CreateMandate } from "@milo/contracts";
import { type SupportedIssuer, supportedIssuers } from "@milo/domain";
import type { ChangeEvent, FormEvent, RefObject } from "react";
import { useCallback, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

export interface HoldingMandateContext {
  issuer: SupportedIssuer | null;
  name: string | null;
  symbol: string;
}

export type StartHoldingMandate = (
  holding: HoldingMandateContext,
  button: HTMLButtonElement
) => void;

function issuerValue(issuer: SupportedIssuer) {
  return `${issuer.source}:${issuer.issuerId}`;
}

const smicQuestion = "和上季度相比，中芯国际的毛利率和产能利用率怎么变了？";

const fieldClass =
  "border-input bg-background focus-visible:outline-ring mt-1.5 block min-h-12 w-full min-w-0 rounded-lg border px-3 py-2 text-base focus-visible:outline-2 focus-visible:outline-offset-2";

interface FormProps {
  error: string | null;
  existingDraft: boolean;
  holding: HoldingMandateContext | null;
  onCancel: () => void;
  onCreate: (draft: CreateMandate) => Promise<void>;
  pending: string | null;
  secConfigured: boolean | null;
  titleRef: RefObject<HTMLHeadingElement | null>;
}

export function MandateForm({
  pending,
  error,
  holding,
  titleRef,
  existingDraft,
  onCancel,
  onCreate,
  secConfigured,
}: FormProps) {
  const baseId = useId();
  const [issuer, setIssuer] = useState(() =>
    holding?.issuer ? issuerValue(holding.issuer) : ""
  );
  const selected = supportedIssuers.find(
    (item) => issuerValue(item) === issuer
  );
  const isSmic = selected?.source === "smic";
  const [questionDraft, setQuestionDraft] = useState("");
  const questionInput = useRef<HTMLTextAreaElement>(null);
  const updateQuestion = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) =>
      setQuestionDraft(event.target.value),
    []
  );
  const useExample = useCallback(() => {
    setQuestionDraft(smicQuestion);
    questionInput.current?.focus();
  }, []);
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
      const identity =
        selected?.source === "smic"
          ? { source: selected.source, issuerId: selected.issuerId }
          : {
              source: "sec" as const,
              issuerId:
                selected?.issuerId ?? String(form.get("cik") ?? "").trim(),
            };

      const question = String(form.get("question") ?? "").trim();
      const cadence = form.get("cadence") === "daily" ? "daily" : "weekly";
      if (!question) {
        setValidation("请填写想核对的投资判断或问题。");
        return;
      }
      if (identity.source === "sec" && Number(identity.issuerId) === 0) {
        setValidation("请填写有效的公司 CIK。");
        return;
      }
      if (!globalThis.crypto?.randomUUID) {
        setValidation("请通过本机地址或已配对的 HTTPS 地址打开 Milo。");
        return;
      }
      setValidation(null);
      const fields = JSON.stringify([identity, question, cadence]);
      if (lastRequest.current?.fields !== fields) {
        lastRequest.current = { fields, id: globalThis.crypto.randomUUID() };
      }
      await onCreate({
        ...identity,
        question,
        cadence,
        requestId: lastRequest.current.id,
      });
    },
    [onCreate, selected]
  );

  return (
    <form
      aria-labelledby={`${baseId}-title`}
      className="bg-secondary/50 border-border rounded-xl border p-4 sm:p-6"
      onSubmit={submit}
    >
      <h2
        className="focus-visible:outline-ring scroll-mt-4 rounded-sm text-lg font-medium focus-visible:outline-2"
        id={`${baseId}-title`}
        ref={titleRef}
        tabIndex={-1}
      >
        新建委托
      </h2>
      <p className="text-muted-foreground mt-1 text-sm leading-6">
        {holding ? (
          <span className="wrap-anywhere">
            来自持仓　
            {[holding.name, holding.symbol].filter(Boolean).join(" · ")}
            {holding.issuer ? null : "。请选择实际发布公告的公司。"}
          </span>
        ) : (
          "选择公司，写下你想在下一份披露中核对的问题。"
        )}
      </p>
      {existingDraft ? (
        <p className="mt-2 text-sm" role="status">
          当前委托仍在编辑。请先保存或取消，再从另一项持仓发起。
        </p>
      ) : null}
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
            {(["smic", "sec"] as const).map((source) => (
              <optgroup
                key={source}
                label={source === "smic" ? "公司官网" : "美国 SEC"}
              >
                {supportedIssuers
                  .filter((item) => item.source === source)
                  .map((item) => (
                    <option key={item.issuerId} value={issuerValue(item)}>
                      {item.name}
                    </option>
                  ))}
                {source === "sec" && (
                  <option value="other">其他公司（输入 SEC CIK）</option>
                )}
              </optgroup>
            ))}
          </select>
          {isSmic ? (
            <p className="text-muted-foreground mt-2 text-sm leading-6">
              跟踪中芯国际官网的季度未经审计业绩公告。Milo
              可核对营收、毛利率与产能利用率，其他问题可查阅原文。
            </p>
          ) : null}
          {issuer !== "" && !isSmic && secConfigured === false && (
            <p className="text-muted-foreground mt-2 text-sm leading-6">
              可以先保存委托。在主机配置 SEC_USER_AGENT 后，Milo 才能检查美国
              SEC 的新披露。
            </p>
          )}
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
            onChange={updateQuestion}
            placeholder={
              isSmic
                ? "写下你想从下一期业绩公告核对的问题"
                : "例如：下次财报里，库存增速有没有低于收入增速？"
            }
            ref={questionInput}
            required
            rows={3}
            value={questionDraft}
          />
          {isSmic && questionDraft.length === 0 ? (
            <Button
              className="mt-1 min-h-11 max-w-full justify-start px-2 text-left whitespace-normal"
              onClick={useExample}
              type="button"
              variant="ghost"
            >
              填入示例问题：跟踪毛利率与产能利用率
            </Button>
          ) : null}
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
