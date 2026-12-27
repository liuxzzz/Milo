"use client";

import {
  type CreateMandate,
  type IssuerThesis,
  issuerThesisHistorySchema,
  watchLabels,
  watchMetricSchema,
} from "@milo/contracts";
import {
  filingMetricLabel,
  matchSecMetrics,
  matchSmicMetrics,
  type SupportedIssuer,
} from "@milo/domain";
import type { ChangeEvent, FormEvent, RefObject } from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { loadMemory } from "@/components/assistant-ui/personal-memory-api";
import {
  fieldClass,
  IssuerPicker,
  type IssuerTarget,
  initialIssuerChoice,
  resolveIssuer,
} from "@/components/issuer-picker";
import { Button } from "@/components/ui/button";

export interface HoldingMandateContext {
  issuer: SupportedIssuer | null;
  name: string | null;
  symbol: string;
}

export type MandateContext =
  | HoldingMandateContext
  | { issuer: IssuerTarget; question: string }
  | {
      origin: "question-draft";
      issuer: IssuerTarget | null;
      question: string;
      onCreated: () => void;
    };
export type StartMandate = (
  context: MandateContext,
  button: HTMLButtonElement
) => void;

const smicQuestion = "和上季度相比，中芯国际的毛利率和产能利用率怎么变了？";

function PrincipleShortcut({
  isSmic,
  onFill,
}: {
  isSmic: boolean;
  onFill: (labels: string) => void;
}) {
  const active = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  useEffect(() => () => active.current?.abort(), []);
  const fill = useCallback(async () => {
    if (active.current) {
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setNotice("");
    try {
      const { profile } = await loadMemory(
        AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)])
      );
      if (controller.signal.aborted) {
        return;
      }
      const match = isSmic ? matchSmicMetrics : matchSecMetrics;
      const metrics = match(profile?.criteria ?? "");
      if (metrics.length) {
        onFill(metrics.map(filingMetricLabel).join("、"));
      } else {
        setNotice(
          "个人记忆里没有能从这类披露核对的指标。请写明毛利率、经营现金流等指标，或直接填写问题。"
        );
      }
    } catch {
      if (!controller.signal.aborted) {
        setNotice("暂时无法读取个人记忆。可以稍后重试，或直接填写问题。");
      }
    } finally {
      if (!controller.signal.aborted) {
        active.current = null;
        setPending(false);
      }
    }
  }, [isSmic, onFill]);
  return (
    <>
      <Button
        className="min-h-11 max-w-full justify-start px-2 text-left whitespace-normal"
        disabled={pending}
        onClick={fill}
        type="button"
        variant="ghost"
      >
        填入「按我的投资原则核对最新披露」
      </Button>
      <p
        className="text-muted-foreground text-[13px] leading-5 empty:hidden"
        role="status"
      >
        {notice}
      </p>
    </>
  );
}

interface FormProps {
  context: MandateContext | null;
  error: string | null;
  existingDraft: boolean;
  onCancel: () => void;
  onCreate: (draft: CreateMandate) => Promise<void>;
  pending: string | null;
  secConfigured: boolean | null;
  titleRef: RefObject<HTMLHeadingElement | null>;
}

function draftDescription(context: MandateContext | null) {
  if (!context) {
    return "选择公司，写下你想在下一份披露中核对的问题。";
  }
  if ("origin" in context) {
    return "已带入你的问题草稿。确认跟踪公司和检查频率后，保存委托即可开始跟踪。";
  }
  if ("question" in context) {
    return "来自已保存的投资理由。确认问题与频率后，保存委托即可开始跟踪。";
  }
  const name = [context.name, context.symbol].filter(Boolean).join(" · ");
  return `来自持仓　${name}${context.issuer ? "" : "。请选择实际发布公告的公司。"}`;
}

export function MandateForm({
  pending,
  error,
  context,
  titleRef,
  existingDraft,
  onCancel,
  onCreate,
  secConfigured,
}: FormProps) {
  const baseId = useId();
  const initialQuestion =
    context && "question" in context ? context.question : "";
  const [issuer, setIssuer] = useState(() =>
    initialIssuerChoice(context?.issuer)
  );
  const isSmic = issuer.startsWith("smic:");
  const [questionDraft, setQuestionDraft] = useState(initialQuestion);
  const [prefill, setPrefill] = useState<{ metrics?: string } | null>(null);
  const questionInput = useRef<HTMLTextAreaElement>(null);
  const updateQuestion = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) => {
      setPrefill(null);
      setQuestionDraft(event.target.value);
    },
    []
  );
  const useExample = useCallback(() => {
    setPrefill({});
    setQuestionDraft(smicQuestion);
    questionInput.current?.focus();
  }, []);
  const usePrinciples = useCallback((labels: string) => {
    setPrefill({ metrics: labels });
    setQuestionDraft("按我的投资原则核对最新披露");
    questionInput.current?.focus();
  }, []);
  const lastRequest = useRef<{ fields: string; id: string } | null>(null);
  const [validation, setValidation] = useState<string | null>(null);

  const selectIssuer = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => {
      const nextIssuer = event.target.value;
      if (prefill) {
        setPrefill(null);
        setQuestionDraft("");
      }
      setIssuer(nextIssuer);
      setValidation(null);
    },
    [prefill]
  );
  const submit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const identity = resolveIssuer(issuer, form.get("cik"));
      const question = String(form.get("question") ?? "").trim();
      const cadence = form.get("cadence") === "daily" ? "daily" : "weekly";
      if (!question) {
        setValidation("请填写想核对的投资判断或问题。");
        return;
      }
      if (!identity) {
        setValidation("请填写有效的公司 CIK。");
        return;
      }
      if (!globalThis.crypto?.randomUUID) {
        setValidation("请通过本机地址或已配对的 HTTPS 地址打开 Milo。");
        return;
      }
      setValidation(null);
      const initialRationale = String(
        form.get("initialRationale") ?? ""
      ).trim();
      const watchMetric = watchMetricSchema.safeParse(
        form.get("watchMetric")
      ).data;
      const fields = JSON.stringify([
        identity,
        question,
        cadence,
        initialRationale,
        watchMetric,
      ]);
      if (lastRequest.current?.fields !== fields) {
        lastRequest.current = { fields, id: globalThis.crypto.randomUUID() };
      }
      await onCreate({
        ...identity,
        ...(initialRationale && { initialRationale }),
        ...(watchMetric && { watchMetric }),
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
      <h2
        className="focus-visible:outline-ring scroll-mt-4 rounded-sm text-lg font-medium focus-visible:outline-2"
        id={`${baseId}-title`}
        ref={titleRef}
        tabIndex={-1}
      >
        新建委托
      </h2>
      <p className="text-muted-foreground mt-1 text-sm leading-6 wrap-anywhere">
        {draftDescription(context)}
      </p>
      {existingDraft ? (
        <p className="mt-2 text-sm" role="status">
          当前委托仍在编辑。请先保存或取消，再发起新的委托。
        </p>
      ) : null}
      <fieldset className="mt-4 grid min-w-0 gap-4" disabled={pending !== null}>
        <IssuerPicker
          id={baseId}
          initial={context?.issuer ?? null}
          label="跟踪公司"
          onChange={selectIssuer}
          value={issuer}
        />
        {isSmic ? (
          <p className="text-muted-foreground mt-2 text-sm leading-6">
            跟踪中芯国际官网的季度未经审计业绩公告。Milo
            可核对营收、净利润（集团合并口径）、经营活动现金流量净额、毛利率和产能利用率。
          </p>
        ) : null}
        {issuer !== "" && !isSmic && secConfigured === false && (
          <p className="text-muted-foreground mt-2 text-sm leading-6">
            可以先保存委托。在主机配置 SEC_USER_AGENT 后，Milo 才能检查美国 SEC
            的新披露。
          </p>
        )}
        <InitialReason baseId={baseId} issuer={issuer} key={issuer} />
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
          {questionDraft.length === 0 && issuer !== "" && (
            <PrincipleShortcut
              isSmic={isSmic}
              key={issuer}
              onFill={usePrinciples}
            />
          )}
          {prefill?.metrics !== undefined && (
            <p
              className="text-muted-foreground mt-2 text-[13px] leading-5"
              role="status"
            >
              当前匹配到{prefill.metrics}。每次检查时会重新读取你的投资原则。
            </p>
          )}
        </div>
        <div>
          <label className="text-sm font-medium" htmlFor={`${baseId}-watch`}>
            什么变化值得优先复查？
          </label>
          <select
            className={fieldClass}
            defaultValue=""
            id={`${baseId}-watch`}
            name="watchMetric"
          >
            <option value="">只跟踪问题</option>
            {watchMetricSchema.options.map((metric) => (
              <option key={metric} value={metric}>
                {watchLabels[metric]}同比下降
              </option>
            ))}
          </select>
          <p className="text-muted-foreground mt-1 text-xs leading-5">
            条件随本项委托固定。Milo 会列出变化和原文，由你决定是否调整判断。
          </p>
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

function InitialReason({ issuer, baseId }: { issuer: string; baseId: string }) {
  const [saved, setSaved] = useState<IssuerThesis | null>(null);
  const [loading, setLoading] = useState(Boolean(resolveIssuer(issuer, null)));
  useEffect(() => {
    const target = resolveIssuer(issuer, null);
    if (!target) {
      return;
    }
    const controller = new AbortController();
    async function read(url: string) {
      try {
        const response = await fetch(url, {
          signal: controller.signal,
          cache: "no-store",
        });
        if (!response.ok) {
          return;
        }
        const { entries } = issuerThesisHistorySchema.parse(
          await response.json()
        );
        if (!controller.signal.aborted) {
          setSaved(entries[0] ?? null);
        }
      } catch {
        // The server enforces first-revision conflicts even if the preview is unavailable.
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }
    void read(`/api/theses/${target.source}/${target.issuerId}`);
    return () => controller.abort();
  }, [issuer]);
  if (!issuer) {
    return null;
  }
  if (loading) {
    return (
      <p className="text-muted-foreground text-sm" role="status">
        正在读取公司投资理由…
      </p>
    );
  }
  if (saved) {
    return (
      <div className="border-border border-l-2 pl-3 text-sm">
        <p className="text-muted-foreground mb-1">
          沿用我的持有理由 · 第 {saved.revision} 版
        </p>
        <p className="wrap-anywhere">{saved.rationale}</p>
      </div>
    );
  }
  return (
    <div>
      <label className="text-sm font-medium" htmlFor={`${baseId}-reason`}>
        我为什么愿意长期持有？
      </label>
      <textarea
        className={fieldClass}
        id={`${baseId}-reason`}
        maxLength={2000}
        name="initialRationale"
        placeholder="例如，产能利用率回升，有望逐步改善盈利能力。"
        rows={2}
      />
      <p className="text-muted-foreground mt-1 text-xs leading-5">
        选填，填写后将保存为公司的首版投资理由。已有理由请留空沿用。
      </p>
    </div>
  );
}
