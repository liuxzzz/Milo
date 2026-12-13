import type { ConversationTurn } from "@milo/contracts";
import { Text, Textarea, View } from "@tarojs/components";
import { useCallback, useRef, useState } from "react";
import { api, describeError, newRequestId, RequestError } from "./api";
import { useResource } from "./resource";
import { Action, Empty, Failure } from "./ui";

export function Chat({
  conversationId,
  initialQuestion,
  onSelect,
}: {
  conversationId: string | null;
  initialQuestion: string;
  onSelect: (id: string | null) => void;
}) {
  const directory = useResource(api.conversations);
  const [showHistory, setShowHistory] = useState(false);

  return (
    <View className="stack">
      <View className="section-heading">
        <Text ariaRole="heading" className="section-title">
          对话
        </Text>
        <View className="actions">
          <Action onClick={() => setShowHistory(!showHistory)}>
            {showHistory ? "收起历史" : "历史对话"}
          </Action>
          <Action onClick={() => onSelect(newRequestId())}>新对话</Action>
        </View>
      </View>
      {showHistory && (
        <View className="card stack">
          {directory.error && (
            <Failure message={directory.error} retry={directory.reload} />
          )}
          {directory.data?.conversations.length === 0 && (
            <Text className="muted">暂无历史对话</Text>
          )}
          {directory.data?.conversations.map((row) => (
            <Action
              key={row.id}
              onClick={() => {
                onSelect(row.id);
                setShowHistory(false);
              }}
            >
              {row.title}
            </Action>
          ))}
        </View>
      )}
      <Thread
        id={conversationId}
        initialQuestion={initialQuestion}
        key={conversationId ?? "draft"}
        onCreated={onSelect}
        refreshDirectory={directory.reload}
      />
    </View>
  );
}

function Thread({
  id,
  initialQuestion,
  onCreated,
  refreshDirectory,
}: {
  id: string | null;
  initialQuestion: string;
  onCreated: (id: string) => void;
  refreshDirectory: () => Promise<void>;
}) {
  const load = useCallback(async () => {
    if (!id) {
      return null;
    }
    try {
      return await api.conversation(id);
    } catch (failure) {
      if (failure instanceof RequestError && failure.status === 404) {
        return null;
      }
      throw failure;
    }
  }, [id]);
  const thread = useResource(load);
  const [question, setQuestion] = useState(initialQuestion);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [localTurn, setLocalTurn] = useState<ConversationTurn>();
  const assigned = useRef<string | null>(null);
  const latest = thread.data?.turns.at(-1);
  const pending = localTurn ?? (latest?.answer === null ? latest : undefined);

  const sendLabel = pending ? "重试回复" : "发送";

  async function send() {
    const text = pending?.question ?? question.trim();
    if (!text || busy || thread.loading || thread.error) {
      return;
    }
    const conversationId = id ?? assigned.current ?? newRequestId();
    const message = pending ?? {
      id: newRequestId(),
      question: text,
      answer: null,
    };
    assigned.current = conversationId;
    setBusy(true);
    setError("");
    setLocalTurn(message);
    try {
      if (!thread.data) {
        await api.createConversation(conversationId);
      }
      await api.message(conversationId, message.id, text, latest?.id ?? null);
      setLocalTurn(undefined);
      setQuestion("");
      if (id) {
        await thread.reload();
      } else {
        onCreated(conversationId);
      }
    } catch (failure) {
      setError(describeError(failure));
      await thread.reload();
    } finally {
      setBusy(false);
      void refreshDirectory();
    }
  }

  async function loadPrevious() {
    if (!(id && thread.data?.before) || busy) {
      return;
    }
    setBusy(true);
    setError("");
    try {
      const older = await api.conversation(id, thread.data.before);
      thread.setData({
        ...thread.data,
        turns: [...older.turns, ...thread.data.turns],
        before: older.before,
      });
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <View className="stack">
      {thread.error && <Failure message={thread.error} retry={thread.reload} />}
      {thread.loading && !thread.data && (
        <Text className="muted">正在读取对话…</Text>
      )}
      {!(
        thread.loading ||
        thread.error ||
        thread.data?.turns.length ||
        localTurn
      ) && (
        <Empty
          description="问问你的持仓、读一份财报，或告诉 Milo 该持续关注什么。"
          title="想研究什么？"
        />
      )}
      {thread.data?.before && (
        <Action disabled={busy} onClick={loadPrevious}>
          更早的消息
        </Action>
      )}
      {thread.data?.turns.map((turn) => (
        <Turn key={turn.id} turn={turn} />
      ))}
      {localTurn && latest?.id !== localTurn.id && <Turn turn={localTurn} />}
      {busy && localTurn && <Text className="muted">Milo 正在研究…</Text>}
      {error && <Failure message={error} />}
      <View className="composer stack">
        <Textarea
          aria-label="研究问题"
          className="input textarea"
          disabled={busy || Boolean(pending)}
          maxlength={4000}
          onInput={(event) => setQuestion(event.detail.value)}
          placeholder="问问 Milo…"
          value={pending?.question ?? question}
        />
        <View className="actions">
          <Action
            disabled={
              busy ||
              thread.loading ||
              Boolean(thread.error) ||
              !(pending ?? question.trim())
            }
            onClick={send}
            primary
          >
            {busy ? "处理中…" : sendLabel}
          </Action>
        </View>
      </View>
    </View>
  );
}

function Turn({ turn }: { turn: ConversationTurn }) {
  return (
    <View className="stack">
      {turn.question && (
        <View className="message user-message">
          <Text className="meta">你</Text>
          <Text className="body evidence">{turn.question}</Text>
        </View>
      )}
      {turn.answer && (
        <View className="message">
          <Text className="meta">Milo</Text>
          <Text className="body evidence">{turn.answer}</Text>
        </View>
      )}
    </View>
  );
}
