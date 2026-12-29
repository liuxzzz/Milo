"use client";

import type {
  InvestmentPreferences,
  InvestmentProfileSnapshot,
  ProfileCheck,
} from "@milo/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { MemoryEditor } from "./memory-editor";
import { MemoryList } from "./memory-list";
import {
  type MemoryEdit,
  parseMemoryEdit,
  planMemoryEdit,
} from "./personal-memory";
import {
  checkMemory,
  loadMemory,
  MemoryConflict,
  saveMemory,
} from "./personal-memory-api";

type Action =
  | { kind: "read"; command?: string }
  | { kind: "save"; profile: InvestmentPreferences | null }
  | { kind: "check"; number: number };
const pendingText = {
  read: "正在读取个人记忆…",
  save: "正在保存…",
  check: "正在核对本机快照…",
};

function execute(
  action: Action,
  current: InvestmentProfileSnapshot | null | undefined,
  signal: AbortSignal
) {
  if (action.kind === "read") {
    return loadMemory(signal);
  }
  if (!current) {
    throw new Error("请重新载入个人记忆。");
  }
  return action.kind === "check"
    ? checkMemory(current, action.number, signal)
    : saveMemory(current, action.profile, signal);
}

function usePersonalMemory(command: string) {
  const [snapshot, setSnapshot] = useState<InvestmentProfileSnapshot | null>(
    null
  );
  const [edit, setEdit] = useState<MemoryEdit | null>(null);
  const [result, setResult] = useState<ProfileCheck | null>(null);
  const [pending, setPending] = useState<Action["kind"] | null>("read");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [conflict, setConflict] = useState(false);
  const active = useRef<AbortController | null>(null);
  const start = useCallback((change: MemoryEdit | null) => {
    setEdit(change);
    setError("");
    setNotice("");
    setResult(null);
  }, []);
  const loaded = useCallback(
    (data: InvestmentProfileSnapshot, question?: string) => {
      setSnapshot(data);
      setConflict(false);
      const draft = parseMemoryEdit(question ?? "");
      if (question && !draft) {
        setNotice("本次仅查看。需要修改时，请选择对应条目并确认。");
      }
      if (draft) {
        const plan = planMemoryEdit(data.profile, draft);
        if ("error" in plan) {
          setEdit(null);
          setError(plan.error);
          return;
        }
      }
      setEdit(draft);
    },
    []
  );
  const received = useCallback(
    (action: Action, data: InvestmentProfileSnapshot | ProfileCheck) => {
      if ("groups" in data) {
        setResult(data);
        return;
      }
      loaded(data, action.kind === "read" ? action.command : undefined);
      if (action.kind === "save") {
        setNotice(data.profile ? "已更新个人记忆。" : "已清空个人记忆。");
      }
    },
    [loaded]
  );
  const run = useCallback(
    async (action: Action, current?: InvestmentProfileSnapshot | null) => {
      if (active.current) {
        return;
      }
      const controller = new AbortController();
      active.current = controller;
      setPending(action.kind);
      setNotice("");
      setError("");
      setResult(null);
      const { signal } = controller;
      try {
        const data = await execute(
          action,
          current,
          AbortSignal.any([signal, AbortSignal.timeout(15_000)])
        );
        if (!signal.aborted) {
          received(action, data);
        }
      } catch (cause) {
        if (signal.aborted) {
          return;
        }
        setConflict(cause instanceof MemoryConflict || action.kind !== "check");
        setError(
          cause instanceof Error ? cause.message : "暂时无法访问个人记忆。"
        );
      } finally {
        if (active.current === controller) {
          active.current = null;
          setPending(null);
        }
      }
    },
    [received]
  );
  useEffect(() => {
    void run({ kind: "read", command });
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [command, run]);
  const save = useCallback(
    (profile: InvestmentPreferences | null) =>
      run({ kind: "save", profile }, snapshot),
    [run, snapshot]
  );
  const check = useCallback(
    (number: number) => run({ kind: "check", number }, snapshot),
    [run, snapshot]
  );
  const reload = useCallback(
    () => run({ kind: "read" }, snapshot),
    [run, snapshot]
  );
  const cancel = useCallback(() => start(null), [start]);
  return {
    snapshot,
    edit,
    result,
    start,
    pending,
    notice,
    error,
    conflict,
    save,
    check,
    reload,
    cancel,
  };
}

// Owners can manage or clear the profile before configuring any provider.
export function MemoryLauncher() {
  const [open, setOpen] = useState(false);
  const show = useCallback(() => setOpen(true), []);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <Button
        className="text-muted-foreground mt-3 min-h-11 text-[13px]"
        onClick={show}
        type="button"
        variant="ghost"
      >
        个人记忆
      </Button>
      {open === true && <MemoryDialog command="" onClose={close} />}
    </>
  );
}

export function MemoryDialog({
  command,
  onClose,
}: {
  command: string;
  onClose: () => void;
}) {
  const {
    snapshot,
    edit,
    result,
    start,
    pending,
    notice,
    error,
    conflict,
    save,
    check,
    reload,
    cancel,
  } = usePersonalMemory(command);
  const change = useCallback(
    (open: boolean) => {
      if (!open && pending !== "save") {
        onClose();
      }
    },
    [onClose, pending]
  );
  const status = pending ? pendingText[pending] : notice;
  return (
    <Dialog onOpenChange={change} open>
      <DialogContent
        className="bg-sheet max-h-[90dvh] grid-cols-[minmax(0,1fr)] gap-4 overflow-y-auto overscroll-contain rounded-2xl p-5 sm:p-7"
        showCloseButton={pending !== "save"}
      >
        <DialogTitle className="pr-9 text-xl">个人记忆</DialogTitle>
        <DialogDescription className="text-[13px] leading-5">
          只保存你确认的投资目标、期限、风险偏好和原则。内容留在本机，不会发给
          DeepSeek。
        </DialogDescription>
        {error.length > 0 && (
          <p className="text-destructive text-sm leading-6" role="alert">
            {error}
          </p>
        )}
        {(conflict || (!snapshot && error.length > 0)) && (
          <Button
            className="min-h-11"
            disabled={pending !== null}
            onClick={reload}
            type="button"
            variant="outline"
          >
            载入最新版
          </Button>
        )}
        <p className="text-success text-sm empty:hidden" role="status">
          {status}
        </p>
        {snapshot !== null && (
          <fieldset className="min-w-0" disabled={pending !== null || conflict}>
            {edit ? (
              <MemoryEditor
                cancel={cancel}
                edit={edit}
                profile={snapshot.profile}
                save={save}
              />
            ) : (
              <MemoryList
                check={check}
                profile={snapshot.profile}
                result={result}
                start={start}
              />
            )}
          </fieldset>
        )}
      </DialogContent>
    </Dialog>
  );
}
