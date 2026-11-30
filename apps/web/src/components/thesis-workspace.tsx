"use client";
import { issuerName } from "@milo/domain";
import {
  type ChangeEvent,
  type FormEvent,
  type Ref,
  useCallback,
  useId,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import {
  IssuerPicker,
  type IssuerTarget,
  initialIssuerChoice,
  type OpenIssuerThesis,
  resolveIssuer,
} from "@/components/issuer-picker";
import type { StartMandate } from "@/components/mandate-form";
import { SavedThesisCompanies } from "@/components/saved-thesis-companies";
import { ThesisEditor } from "@/components/thesis-editor";
import { Button } from "@/components/ui/button";

export interface ThesisWorkspaceHandle {
  open: OpenIssuerThesis;
}

function ThesisCompanyPicker({
  initial,
  onChoose,
  onCancel,
}: {
  initial: IssuerTarget | null;
  onChoose: (issuer: IssuerTarget) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [value, setValue] = useState(() => initialIssuerChoice(initial));
  const [error, setError] = useState("");
  const change = useCallback((e: ChangeEvent<HTMLSelectElement>) => {
    setValue(e.target.value);
    setError("");
  }, []);
  const choose = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const issuer = resolveIssuer(
        value,
        new FormData(event.currentTarget).get("cik")
      );
      if (issuer) {
        onChoose(issuer);
      } else {
        setError("请填写有效的公司 CIK。");
      }
    },
    [onChoose, value]
  );
  return (
    <form
      className="border-border mt-3 grid min-w-0 gap-3 rounded-lg border p-3"
      onSubmit={choose}
    >
      <IssuerPicker
        id={id}
        initial={initial}
        label="披露公司"
        onChange={change}
        value={value}
      />
      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button className="min-h-11" type="submit">
          打开公司理由
        </Button>
        <Button
          className="min-h-11"
          onClick={onCancel}
          type="button"
          variant="ghost"
        >
          取消选择
        </Button>
      </div>
    </form>
  );
}

export function ThesisWorkspace({
  ref,
  onTrack,
}: {
  ref: Ref<ThesisWorkspaceHandle>;
  onTrack: StartMandate;
}) {
  const [issuer, setIssuer] = useState<IssuerTarget | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [editing, setEditing] = useState(false);
  const [warning, setWarning] = useState("");
  const title = useRef<HTMLHeadingElement>(null);
  const chooseButton = useRef<HTMLButtonElement>(null);
  const origin = useRef<HTMLButtonElement | null>(null);
  const focusTitle = useCallback(
    () => requestAnimationFrame(() => title.current?.focus()),
    []
  );
  const open = useCallback<OpenIssuerThesis>(
    (target, trigger) => {
      if (editing) {
        const changed =
          target.source !== issuer?.source ||
          target.issuerId !== issuer.issuerId;
        setWarning(
          changed
            ? "请先保存或取消当前公司的编辑，再切换公司。你的草稿仍在这里。"
            : ""
        );
      } else {
        setWarning("");
        setChoosing(false);
        setIssuer(target);
        origin.current = trigger;
      }
      focusTitle();
    },
    [editing, focusTitle, issuer]
  );
  useImperativeHandle(ref, () => ({ open }), [open]);
  const choose = useCallback(
    (target: IssuerTarget) => {
      if (chooseButton.current) {
        open(target, chooseButton.current);
      }
    },
    [open]
  );
  const startChoosing = useCallback(() => {
    if (editing) {
      setWarning(
        "请先保存或取消当前公司的编辑，再切换公司。你的草稿仍在这里。"
      );
      focusTitle();
      return;
    }
    setChoosing(true);
    setWarning("");
  }, [editing, focusTitle]);
  const dismissPicker = useCallback(() => {
    setChoosing(false);
    chooseButton.current?.focus();
  }, []);
  const end = useCallback(() => {
    const trigger = origin.current;
    setIssuer(null);
    setWarning("");
    setChoosing(false);
    requestAnimationFrame(() => {
      (trigger?.isConnected && trigger.getClientRects().length
        ? trigger
        : chooseButton.current
      )?.focus();
    });
  }, []);
  const reportEditing = useCallback((value: boolean) => {
    setEditing(value);
    setChoosing(false);
    setWarning("");
  }, []);
  return (
    <section
      aria-label="我的投资理由"
      className="border-border mt-6 min-w-0 border-t py-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xl font-medium tracking-tight">我的投资理由</h2>
        <Button
          aria-expanded={choosing}
          className="min-h-11"
          onClick={startChoosing}
          ref={chooseButton}
          type="button"
          variant="outline"
        >
          {issuer ? "切换公司" : "选择公司"}
        </Button>
      </div>
      {choosing ? (
        <>
          <SavedThesisCompanies onChoose={choose} />
          <ThesisCompanyPicker
            initial={issuer}
            onCancel={dismissPicker}
            onChoose={choose}
          />
        </>
      ) : null}
      {issuer ? (
        <div className="mt-3">
          <h3
            className="focus-visible:outline-ring scroll-mt-4 rounded-sm font-medium focus-visible:outline-2"
            ref={title}
            tabIndex={-1}
          >
            {issuerName(issuer)}
          </h3>
          {warning ? (
            <p className="mt-2 text-sm" role="status">
              {warning}
            </p>
          ) : null}
          <ThesisEditor
            issuer={issuer}
            key={`${issuer.source}:${issuer.issuerId}`}
            onEditing={reportEditing}
            onTrack={onTrack}
          />
          {editing ? null : (
            <Button
              className="mt-2 min-h-11"
              onClick={end}
              type="button"
              variant="ghost"
            >
              收起公司理由
            </Button>
          )}
        </div>
      ) : null}
    </section>
  );
}
