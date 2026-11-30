"use client";

import {
  type AppendMessage,
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
} from "@assistant-ui/react";
import { chatRequestIdHeader, chatResponseSchema } from "@milo/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type ChatTurn,
  chatPayload,
  readChatSession,
  retainTurns,
  writeChatSession,
  writeDraft,
} from "./chat-session";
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

async function requestReply(body: string, id: string, signal: AbortSignal) {
  const response = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", [chatRequestIdHeader]: id },
    body,
    signal,
    cache: "no-store",
  });
  const data: unknown = await response.json();
  if (!response.ok) {
    const message =
      data &&
      typeof data === "object" &&
      "error" in data &&
      typeof data.error === "string"
        ? data.error
        : "Milo 暂时未能回答，请重试。";
    throw new Error(message);
  }
  const parsed = chatResponseSchema.safeParse(data);
  if (!parsed.success) {
    throw new Error("没有收到完整的回答，请重试。");
  }
  return parsed.data.text;
}

function requestError(cause: unknown) {
  if (cause instanceof DOMException && cause.name === "TimeoutError") {
    return "等待回答超时，请重试。";
  }
  return cause instanceof Error &&
    !(cause instanceof TypeError || cause instanceof SyntaxError)
    ? cause.message
    : "连接中断，请重试。";
}

export function AssistantWorkspace() {
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [ready, setReady] = useState(false);
  const [running, setRunning] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const current = useRef<ChatTurn[]>([]);
  const active = useRef<AbortController | null>(null);

  useEffect(() => {
    const restored = readChatSession();
    current.current = restored;
    setTurns(restored);
    setReady(true);
    if (restored.at(-1)?.answer === null) {
      setError("上次提问还没有收到回答。");
    }
    const authorization = authorizationReturn();
    if (authorization) {
      setNotice(authorization);
    }
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, []);

  const publish = useCallback((next: ChatTurn[]) => {
    const retained = retainTurns(next);
    current.current = retained;
    setTurns(retained);
    writeChatSession(retained);
    return retained;
  }, []);

  const run = useCallback(
    async (pending: ChatTurn[]) => {
      const turn = pending.at(-1);
      if (active.current || !turn || turn.answer !== null) {
        return;
      }
      const controller = new AbortController();
      active.current = controller;
      setError("");
      setRunning(true);
      const { body, shortened } = chatPayload(pending);
      setNotice(shortened ? "这次回答使用了节选后的近期对话。" : "");
      try {
        const answer = await requestReply(
          body,
          turn.id,
          AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)])
        );
        if (active.current === controller) {
          publish([...pending.slice(0, -1), { ...turn, answer }]);
        }
      } catch (cause) {
        if (active.current !== controller) {
          return;
        }
        setError(requestError(cause));
      } finally {
        if (active.current === controller) {
          active.current = null;
          setRunning(false);
        }
      }
    },
    [publish]
  );

  const onNew = useCallback(
    async (message: AppendMessage) => {
      if (!ready || active.current) {
        return;
      }
      const question = message.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n")
        .trim();
      if (!question) {
        return;
      }
      const next = publish([
        ...current.current,
        { id: crypto.randomUUID(), question, answer: null },
      ]);
      writeDraft("");
      await run(next);
    },
    [ready, publish, run]
  );
  const retry = useCallback(() => run(current.current), [run]);
  const cancel = useCallback(() => {
    if (active.current) {
      active.current.abort();
      active.current = null;
      setRunning(false);
      setError("已停止等待这次回答。");
    }
    return Promise.resolve();
  }, []);
  const messages = useMemo(
    () =>
      turns.flatMap<DisplayMessage>((turn) => {
        const user: DisplayMessage = {
          id: turn.id,
          role: "user",
          content: turn.question,
        };
        return turn.answer
          ? [
              user,
              {
                id: `${turn.id}-answer`,
                role: "assistant",
                content: turn.answer,
              },
            ]
          : [user];
      }),
    [turns]
  );
  const runtime = useExternalStoreRuntime({
    messages,
    convertMessage,
    isDisabled: !ready,
    isSendDisabled: running,
    isRunning: running,
    onNew,
    onCancel: cancel,
  });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <MiloThread error={error} notice={notice} onRetry={retry} />
    </AssistantRuntimeProvider>
  );
}
