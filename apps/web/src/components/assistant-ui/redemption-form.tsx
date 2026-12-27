"use client";

import { ChevronDown, Minus, Plus } from "lucide-react";
import {
  type FormEvent,
  type MouseEvent,
  useCallback,
  useId,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  redemptionRequest,
  supportsRedemption,
  type TimelineAction,
  type TimelineItem,
} from "./timeline-ui";

function Field({
  label,
  name,
  type = "text",
  max,
  min,
  optional,
}: {
  label: string;
  name: string;
  type?: "date" | "month" | "text";
  max?: string;
  min?: string;
  optional?: boolean;
}) {
  const id = useId();
  return (
    <label className="block min-w-0" htmlFor={id}>
      {label}
      <Input
        className="bg-sheet mt-1 h-11 px-2"
        id={id}
        inputMode={type === "text" ? "decimal" : undefined}
        max={max}
        min={min}
        name={name}
        required={!optional}
        type={type}
      />
    </label>
  );
}

function RateTable({ changed }: { changed: () => void }) {
  const [rows, setRows] = useState([1]);
  const addButton = useRef<HTMLButtonElement>(null);
  const last = useRef<HTMLInputElement>(null);
  const add = useCallback(() => {
    changed();
    setRows((keys) => [...keys, (keys.at(-1) ?? 0) + 1]);
    requestAnimationFrame(() => last.current?.focus());
  }, [changed]);
  const remove = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      changed();
      const id = Number(event.currentTarget.value);
      setRows((keys) => keys.filter((key) => key !== id));
      requestAnimationFrame(() => addButton.current?.focus());
    },
    [changed]
  );
  return (
    <fieldset className="min-w-0 space-y-1.5">
      <legend className="font-medium">赎回费率表</legend>
      <p className="text-muted-foreground text-xs">
        从 0 天起，按持有天数递增，最多 12 档。费率直接填百分数，不用写 %。
      </p>
      <div
        aria-hidden
        className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2.75rem] gap-2"
      >
        <span>起始天数（含）</span>
        <span>费率（%）</span>
      </div>
      {rows.map((key, index) => (
        <div
          className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2.75rem] gap-2"
          key={key}
        >
          <Input
            aria-label={`第 ${index + 1} 档起始天数（含）`}
            className="bg-sheet read-only:bg-muted h-11 px-2"
            defaultValue={index === 0 ? "0" : undefined}
            inputMode="numeric"
            name="days"
            readOnly={index === 0}
            ref={index === rows.length - 1 ? last : undefined}
            required={index !== 0}
          />
          <Input
            aria-label={`第 ${index + 1} 档费率（%）`}
            className="bg-sheet h-11 px-2"
            inputMode="decimal"
            name="rate"
            required
          />
          {index > 0 && (
            <Button
              aria-label={`删除第 ${index + 1} 档`}
              className="size-11"
              onClick={remove}
              type="button"
              value={key}
              variant="ghost"
            >
              <Minus aria-hidden />
            </Button>
          )}
        </div>
      ))}
      <Button
        className="h-11 text-[13px]"
        disabled={rows.length >= 12}
        onClick={add}
        ref={addButton}
        type="button"
        variant="outline"
      >
        <Plus aria-hidden />
        添加一档
      </Button>
    </fieldset>
  );
}

export function RedemptionForm({
  ask,
  row,
}: {
  ask: TimelineAction["ask"];
  row: TimelineItem;
}) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState("");
  const confirm = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const toggle = useCallback(() => {
    setExpanded((value) => !value);
    requestAnimationFrame(() => {
      button.current?.focus({ preventScroll: true });
      button.current?.scrollIntoView({ block: "start", behavior: "instant" });
    });
  }, []);
  const changed = useCallback(() => {
    setError("");
    if (confirm.current) {
      confirm.current.checked = false;
    }
  }, []);
  const reset = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      if (event.target !== confirm.current) {
        changed();
      }
    },
    [changed]
  );
  const submit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!expanded) {
        return;
      }
      const result = redemptionRequest(row, new FormData(event.currentTarget));
      if ("error" in result) {
        setError(result.error);
        return;
      }
      ask(result.question);
    },
    [ask, expanded, row]
  );

  if (!supportsRedemption(row)) {
    return (
      <p className="text-muted-foreground mt-2 text-xs leading-5">
        这笔赎回的币种为 {row.currency}
        ，目前仅支持人民币普通场外基金的赎回费试算。
      </p>
    );
  }
  return (
    <div className="@container mt-2 text-[13px] leading-5">
      <Button
        aria-controls={id}
        aria-expanded={expanded}
        className="h-11 scroll-mt-2 px-3 text-[13px]"
        onClick={toggle}
        ref={button}
        type="button"
        variant="secondary"
      >
        试算赎回费
        <ChevronDown
          aria-hidden
          className={expanded ? "rotate-180" : undefined}
        />
      </Button>
      <form
        aria-label="赎回费试算凭证"
        autoComplete="off"
        className="mt-3 min-w-0 space-y-3"
        hidden={!expanded}
        id={id}
        onChange={reset}
        onSubmit={submit}
      >
        <p className="font-medium">
          <span className="mr-2 font-mono">{row.ref}</span>
          <bdi>{row.label}</bdi> · 赎回确认日{" "}
          <time dateTime={row.date}>{row.date}</time>
        </p>
        <div className="grid min-w-0 grid-cols-1 gap-2 @sm:grid-cols-3">
          <Field
            label="起始月份（月初 0 份）"
            max={row.date.slice(0, 7)}
            name="startMonth"
            type="month"
          />
          <Field label="实际单位净值（元）" name="nav" />
          <Field label="净值日" max={row.date} name="navDate" type="date" />
        </div>
        <div>
          <div className="grid min-w-0 grid-cols-1 gap-2 @xs:grid-cols-2">
            <Field
              label="费率表生效日"
              max={row.date}
              name="validFrom"
              type="date"
            />
            <Field
              label="费率表有效至"
              min={row.date}
              name="validThrough"
              type="date"
            />
          </div>
          <p className="text-muted-foreground mt-1 text-xs">
            有效期须同时覆盖净值日和赎回确认日。
          </p>
        </div>
        <RateTable changed={changed} />
        <fieldset className="min-w-0">
          <legend className="mb-1 font-medium">与凭证核对（选填）</legend>
          <div className="grid min-w-0 grid-cols-2 gap-2">
            <Field label="实收费用（元）" name="fee" optional />
            <Field label="实到账（元）" name="net" optional />
          </div>
        </fieldset>
        <p className="text-muted-foreground text-xs leading-5">
          仅在本机试算，输入内容会随本机对话保存。
        </p>
        <label
          className="flex min-h-11 cursor-pointer items-start gap-2"
          htmlFor={`${id}-confirm`}
        >
          <input
            className="accent-success focus-visible:outline-ring mt-0.5 size-4 shrink-0 focus-visible:outline-2"
            id={`${id}-confirm`}
            name="confirmed"
            ref={confirm}
            required
            type="checkbox"
            value="yes"
          />
          我确认这是人民币普通场外基金，起始月月初持有 0
          份。本次适用以上费率表和先进先出规则，按申购与赎回确认日的自然日差计天，每批费用四舍五入到分。
        </label>
        {error.length > 0 && (
          <p className="text-destructive" role="alert">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button
            className="h-11"
            onClick={toggle}
            type="button"
            variant="ghost"
          >
            收起
          </Button>
          <Button className="h-11" type="submit">
            确认并试算
          </Button>
        </div>
      </form>
    </div>
  );
}
