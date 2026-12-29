"use client";

import { formatHoldQuestion, holdTermsSchema } from "@milo/contracts";
import { checkHoldSale } from "@milo/domain";
import {
  type FormEvent,
  type KeyboardEvent,
  useCallback,
  useId,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { TimelineAction, TimelineItem } from "./timeline-ui";

export function HoldForm({
  row,
  ask,
}: {
  row: TimelineItem;
  ask: TimelineAction["ask"];
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const toggle = useRef<HTMLButtonElement>(null);
  const date = useRef<HTMLInputElement>(null);
  const price = useRef<HTMLInputElement>(null);
  const check = checkHoldSale(row);
  const expand = useCallback(() => {
    setOpen(!open);
    setError("");
    requestAnimationFrame(() => {
      const field = open ? toggle.current : date.current;
      field?.focus({ preventScroll: true });
      field
        ?.closest("[data-hold-form]")
        ?.scrollIntoView({ block: "nearest", behavior: "instant" });
    });
  }, [open]);
  const dismiss = useCallback(
    (event: KeyboardEvent<HTMLInputElement | HTMLButtonElement>) => {
      if (event.key === "Escape" && !event.nativeEvent.isComposing) {
        event.preventDefault();
        expand();
      }
    },
    [expand]
  );
  const clear = useCallback(() => setError(""), []);
  const submit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const terms = holdTermsSchema.safeParse({
        date: date.current?.value,
        price: price.current?.value.trim(),
      });
      if (!terms.success || terms.data.date < row.date) {
        const invalidDate =
          (!terms.success &&
            terms.error.issues.some((issue) => issue.path[0] === "date")) ||
          (date.current?.value ?? "") < row.date;
        setError(
          invalidDate
            ? `请选择 ${row.date} 当天或以后的估值日。`
            : "假设单价应大于 0，整数最多 12 位，小数最多 8 位。"
        );
        (invalidDate ? date : price).current?.focus();
        return;
      }
      ask(formatHoldQuestion(row.ref, terms.data));
    },
    [ask, row]
  );
  if (typeof check === "string") {
    return (
      <p className="text-muted-foreground mt-1 text-xs leading-5">
        暂不能试算「假如当时没卖」。{check}
      </p>
    );
  }
  return (
    <div className="mt-1 scroll-my-3" data-hold-form="">
      <Button
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        className="min-h-11 px-2 text-[13px]"
        onClick={expand}
        ref={toggle}
        type="button"
        variant="secondary"
      >
        {open ? "收起试算" : "假如当时没卖"}
      </Button>
      {open === true && (
        <form
          aria-label="假如当时没卖"
          className="mt-2 space-y-2 rounded-lg border p-3 text-[13px] leading-5"
          id={id}
          noValidate
          onChange={clear}
          onSubmit={submit}
        >
          <p className="font-medium">
            {row.ref} · <bdi>{row.label}</bdi>
          </p>
          <p className="text-muted-foreground text-xs">
            {row.date} 卖出 {row.quantity}，净额{" "}
            {check.cash.toFixed(Math.max(2, check.cash.decimalPlaces()))}{" "}
            {row.currency ?? "（币种未知）"}。按原交易币种试算，单价由你提供。
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="grid min-w-0 gap-1">
              估值日
              <Input
                className="h-11 w-full min-w-0"
                min={row.date}
                name="date"
                onKeyDown={dismiss}
                ref={date}
                required
                type="date"
              />
            </label>
            <label className="grid min-w-0 gap-1">
              假设单价{row.currency ? ` · ${row.currency}` : " · 原币"}
              <Input
                autoComplete="off"
                className="h-11"
                inputMode="decimal"
                name="price"
                onKeyDown={dismiss}
                placeholder="填写每股价格"
                ref={price}
                required
                type="text"
              />
            </label>
          </div>
          {error !== "" && (
            <p className="text-destructive text-xs" role="alert">
              {error}
            </p>
          )}
          <Button className="min-h-11" onKeyDown={dismiss} type="submit">
            试算持有差额
          </Button>
        </form>
      )}
    </div>
  );
}
