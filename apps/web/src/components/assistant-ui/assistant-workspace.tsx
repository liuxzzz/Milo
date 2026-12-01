"use client";

import {
  type AppendMessage,
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
} from "@assistant-ui/react";
import {
  type ConversationDirectory,
  type ConversationTurn,
  conversationPageSchema,
  conversationReplySchema,
} from "@milo/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { readDraft, writeDraft } from "./chat-session";
import {
  ConversationApiError,
  conversationApi,
  errorText,
} from "./conversation-api";
import { MiloThread } from "./thread";

interface DisplayMessage {
  content: string;
  id: string;
  role: "user" | "assistant";
}
const convertMessage = (message: DisplayMessage) => message;

function authorizationReturn() {
  const url = new URL(window.location.href);
  const value = url.searchParams.get("ledger");
  if (value !== "connected" && value !== "error") {
    return "";
  }
  url.searchParams.delete("ledger");
  window.history.replaceState(window.history.state, "", url);
  return value === "connected"
    ? "同花顺授权已返回，可以继续询问持仓。"
    : "本次同花顺授权未完成，可以在对话中重新连接。";
}

function displayMessages(turns: ConversationTurn[]) {
  return turns.flatMap<DisplayMessage>((turn) => {
    const result: DisplayMessage[] = [];
    if (!turn.announcement) {
      result.push({ id: turn.id, role: "user", content: turn.question });
    }
    if (turn.answer) {
      result.push({
        id: `${turn.id}-answer`,
        role: "assistant",
        content: turn.answer,
      });
    }
    return result;
  });
}

export function AssistantWorkspace({
  id,
  tracking,
  onSaved,
}: {
  id: string;
  tracking: ConversationDirectory["tracking"];
  onSaved: () => void;
}) {
  const path = `/${id}`;
  const [turns, setTurns] = useState<ConversationTurn[]>([]);
  const [before, setBefore] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [recoveredDraft, setRecoveredDraft] = useState<{
    question: string;
  } | null>(null);
  const [running, setRunning] = useState(false);
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [paging, setPaging] = useState(false);
  const active = useRef<AbortController | null>(null);
  const alive = useRef<boolean>(false);
  const version = useRef(0);
  const load = useCallback(async () => {
    version.current += 1;
    const revision = version.current;
    const page = conversationPageSchema.parse(await conversationApi(path));
    if (!alive.current || revision !== version.current) {
      return;
    }
    setTurns(page.turns);
    setBefore(page.before);
    setRemoteBusy(
      Boolean(page.busyUntil && Date.parse(page.busyUntil) > Date.now())
    );
    setReady(true);
    setError(
      page.turns.at(-1)?.answer === null ? "上次提问还没有收到回答。" : ""
    );
  }, [path]);
  const reload = useCallback(async () => {
    try {
      await load();
    } catch (cause) {
      if (alive.current) {
        setError(errorText(cause));
      }
    }
  }, [load]);
  useEffect(() => {
    alive.current = true;
    void reload();
    const finished = (event: Event) => {
      if (
        event instanceof CustomEvent &&
        event.detail === id &&
        !active.current
      ) {
        void reload();
      }
    };
    window.addEventListener("milo:reply-finished", finished);
    const authorization = authorizationReturn();
    if (authorization) {
      setNotice(authorization);
    }
    return () => {
      window.removeEventListener("milo:reply-finished", finished);
      alive.current = false;
      version.current += 1;
    };
  }, [id, reload]);

  useEffect(() => {
    if (!remoteBusy) {
      return;
    }
    const timer = window.setInterval(reload, 1500);
    return () => window.clearInterval(timer);
  }, [remoteBusy, reload]);

  useEffect(() => {
    if (!ready || running || remoteBusy) {
      return;
    }
    let disposed = false;
    let checking = false;
    const check = async () => {
      if (
        checking ||
        document.hidden ||
        active.current ||
        readDraft(id).trim()
      ) {
        return;
      }
      checking = true;
      try {
        const update = await conversationApi(`${path}/updates`, {});
        if (!(disposed || active.current) && update) {
          await reload();
          onSaved();
        }
      } catch {
        /* The next poll retries durable, unread findings. */
      } finally {
        checking = false;
      }
    };
    const refocus = () => {
      if (!active.current) {
        void reload();
        void check();
      }
    };
    void check();
    const timer = window.setInterval(check, 60_000);
    window.addEventListener("focus", refocus);
    document.addEventListener("visibilitychange", refocus);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", refocus);
      document.removeEventListener("visibilitychange", refocus);
    };
  }, [id, path, onSaved, ready, reload, remoteBusy, running]);

  const run = useCallback(
    async (turn: ConversationTurn, after: string | null) => {
      if (active.current || !ready || remoteBusy) {
        return;
      }
      const controller = new AbortController();
      active.current = controller;
      version.current += 1;
      setRunning(true);
      setError("");
      setNotice("");
      try {
        const data = conversationReplySchema.parse(
          await conversationApi(
            `${path}/messages`,
            { id: turn.id, question: turn.question, after },
            controller.signal
          )
        );
        setTurns((previous) =>
          previous.map((row) => (row.id === turn.id ? data.turn : row))
        );
        if (data.shortened) {
          setNotice("这次回答使用了节选后的近期对话。");
        }
      } catch (cause) {
        if (cause instanceof ConversationApiError && cause.status === 409) {
          await reload();
          writeDraft(turn.question, id);
          setRecoveredDraft({ question: turn.question });
        }
        setError(
          controller.signal.aborted ? "已停止等待这次回答。" : errorText(cause)
        );
      } finally {
        active.current = null;
        setRunning(false);
        if (!alive.current) {
          window.dispatchEvent(
            new CustomEvent("milo:reply-finished", { detail: id })
          );
        }
        onSaved();
      }
    },
    [id, path, ready, remoteBusy, reload, onSaved]
  );

  const onNew = useCallback(
    async (message: AppendMessage) => {
      if (!ready || active.current || remoteBusy) {
        return;
      }
      const question = message.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n")
        .trim();
      if (!question) {
        return;
      }
      const turn = { id: crypto.randomUUID(), question, answer: null };
      setTurns((previous) => [...previous, turn]);
      writeDraft("", id);
      await run(turn, turns.at(-1)?.id ?? null);
    },
    [id, ready, remoteBusy, run, turns]
  );
  const retry = useCallback(async () => {
    const last = turns.at(-1);
    if (!(ready && last) || last.answer !== null) {
      await reload();
      return;
    }
    await run(last, turns.at(-2)?.id ?? null);
  }, [turns, ready, run, reload]);
  const older = useCallback(async () => {
    if (!before || paging) {
      return;
    }
    setPaging(true);
    try {
      const page = conversationPageSchema.parse(
        await conversationApi(`${path}?before=${before}`)
      );
      if (alive.current) {
        setTurns((previous) => [
          ...page.turns.filter(
            (turn) => !previous.some((row) => row.id === turn.id)
          ),
          ...previous,
        ]);
        setBefore(page.before);
      }
    } catch (cause) {
      if (alive.current) {
        setError(errorText(cause));
      }
    } finally {
      if (alive.current) {
        setPaging(false);
      }
    }
  }, [before, paging, path]);
  const cancel = useCallback(() => {
    active.current?.abort();
    return Promise.resolve();
  }, []);
  const messages = useMemo(() => displayMessages(turns), [turns]);
  const runtime = useExternalStoreRuntime({
    messages,
    convertMessage,
    isDisabled: !ready || remoteBusy,
    isSendDisabled: running || remoteBusy,
    isRunning: running,
    onNew,
    onCancel: cancel,
  });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <MiloThread
        error={remoteBusy ? "" : error}
        id={id}
        notice={remoteBusy ? "Milo 正在完成这段对话的回答…" : notice}
        onOlder={before ? older : undefined}
        onRetry={retry}
        paging={paging}
        ready={ready}
        recoveredDraft={recoveredDraft}
        retryLabel={turns.at(-1)?.answer === null ? "重试回答" : "重新加载"}
        tracking={tracking}
      />
    </AssistantRuntimeProvider>
  );
}
