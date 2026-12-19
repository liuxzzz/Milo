import type { ConversationTurn, ReviewCharts } from "@milo/contracts";
import { Text, Textarea, View } from "@tarojs/components";
import { type ReactNode, useCallback, useRef, useState } from "react";
import {
  api,
  describeError,
  newRequestId,
  openWebPage,
  RequestError,
} from "./api";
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
  const [local, setLocal] = useState(true);

  function select(id: string) {
    setLocal(true);
    onSelect(id);
    setShowHistory(false);
  }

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
          <Action onClick={() => select(newRequestId())}>新对话</Action>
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
            <Action key={row.id} onClick={() => select(row.id)}>
              {row.title}
            </Action>
          ))}
        </View>
      )}
      <Thread
        id={conversationId}
        initialQuestion={initialQuestion}
        key={conversationId ?? "draft"}
        local={local}
        onCreated={onSelect}
        refreshDirectory={directory.reload}
        setLocal={setLocal}
      />
    </View>
  );
}

function Thread({
  id,
  initialQuestion,
  local,
  setLocal,
  onCreated,
  refreshDirectory,
}: {
  id: string | null;
  initialQuestion: string;
  local: boolean;
  setLocal: (local: boolean) => void;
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

  // Retries remain bound to the original route, including a cloud turn from
  // before this client introduced local review.
  const onDevice = pending ? pending.local === true : local;
  const sendLabel = pending ? "重试回复" : "发送";

  async function send() {
    const text = pending?.question ?? question.trim();
    if (!text || busy || thread.loading || thread.error) {
      return;
    }
    const conversationId = id ?? assigned.current ?? newRequestId();
    const message: ConversationTurn = pending ?? {
      ...(onDevice ? { local: true } : {}),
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
      await api.message(
        conversationId,
        message.id,
        text,
        latest?.id ?? null,
        message.local === true
      );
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
      ) && <ChatIntro onDevice={onDevice} />}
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
        <ChatMode
          local={onDevice}
          locked={busy || Boolean(pending) || thread.loading}
          select={setLocal}
        />
        <Textarea
          aria-label="研究问题"
          className="input textarea"
          disabled={busy || Boolean(pending)}
          maxlength={4000}
          onInput={(event) => setQuestion(event.detail.value)}
          placeholder={onDevice ? "查持仓、复盘成交…" : "向 DeepSeek 提问…"}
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

function ChatIntro({ onDevice }: { onDevice: boolean }) {
  return (
    <Empty
      description={
        onDevice
          ? "可以问「我的持仓有哪些？」或「复盘最近一笔卖出」。在首页的「交易流水」和「导入持仓快照」中导入 CSV。"
          : "可以问「中芯国际的毛利率同比如何变化？」或交代下一份财报要核对的问题。"
      }
      title={onDevice ? "想复盘什么？" : "想研究什么？"}
    >
      {onDevice && (
        <Action onClick={() => openWebPage("/")}>打开首页导入 ↗</Action>
      )}
    </Empty>
  );
}

function ChatMode({
  local,
  locked,
  select,
}: {
  local: boolean;
  locked: boolean;
  select: (local: boolean) => void;
}) {
  return (
    <View className="field">
      <View className="actions">
        <Action
          disabled={locked}
          onClick={() => select(true)}
          pressed={local}
          primary={local}
        >
          本机复盘
        </Action>
        <Action
          disabled={locked}
          onClick={() => select(false)}
          pressed={!local}
          primary={!local}
        >
          DeepSeek 研究
        </Action>
      </View>
      <Text className="muted">
        {local
          ? "问题和计算留在 Milo 主机，不发送给云端模型。"
          : "DeepSeek 会收到本轮问题、近期云端对话和所需的工具结果，可能包含同花顺持仓与投资偏好。本机复盘消息不会随附。"}
      </Text>
    </View>
  );
}

// The local formatter emits only these two inline styles. Treat code spans
// (including imported notes) as literal text, even when they contain **.
const reviewMarkup = /`[^`\r\n]+`|\*\*[^*`\r\n]+\*\*/gu;

function ReviewText({ answer }: { answer: string }) {
  const parts: ReactNode[] = [];
  let offset = 0;
  for (const match of answer.matchAll(reviewMarkup)) {
    parts.push(answer.slice(offset, match.index));
    const [token] = match;
    const code = token.startsWith("`");
    parts.push(
      <Text
        className={code ? "review-code" : "review-emphasis"}
        key={match.index}
      >
        {code ? token.slice(1, -1) : token.slice(2, -2)}
      </Text>
    );
    offset = match.index + token.length;
  }
  parts.push(answer.slice(offset));
  return <Text className="body evidence">{parts}</Text>;
}

function ReviewBars({ chart }: { chart: ReviewCharts[number] }) {
  const shares = chart.title === "持仓占比";
  const peak = shares
    ? 100
    : Math.max(...chart.items.map(({ amount }) => Math.abs(Number(amount))));
  return (
    <View className="review-chart stack">
      <View className="between">
        <Text className="review-emphasis">
          {chart.title} · {chart.currency}
        </Text>
        {chart.count > chart.items.length && (
          <Text className="muted">
            按绝对值列前 {chart.items.length} 项，共 {chart.count} 项
          </Text>
        )}
      </View>
      {chart.items.map(({ label, amount }) => {
        const value = Number(amount);
        const scale = shares ? 100 : 50;
        const ratio = peak ? Math.abs(value) / peak : 0;
        const width = Number.isFinite(ratio) ? Math.min(1, ratio) * scale : 0;
        const left = shares ? 0 : 50 - (value < 0 ? width : 0);
        return (
          <View className="field" key={label}>
            <View className="between">
              <Text className="review-label">{label}</Text>
              <Text className="review-value">
                {!shares && value > 0 ? "+" : ""}
                {amount}
                {shares ? "%" : ""}
              </Text>
            </View>
            <View aria-hidden className="review-track">
              {!shares && <View className="review-zero" />}
              <View
                className={value < 0 ? "review-bar loss" : "review-bar"}
                style={{ left: `${left}%`, width: `${width}%` }}
              />
            </View>
          </View>
        );
      })}
    </View>
  );
}

function Turn({ turn }: { turn: ConversationTurn }) {
  const mode = turn.local ? "本机复盘" : "DeepSeek 研究";
  return (
    <View className="stack">
      {turn.question && (
        <View className="message user-message">
          <Text className="meta">你 · {mode}</Text>
          <Text className="body evidence">{turn.question}</Text>
        </View>
      )}
      {turn.answer && (
        <View className="message">
          <Text className="meta">
            Milo · {turn.announcement ? "新披露" : mode}
          </Text>
          {turn.local ? (
            <ReviewText answer={turn.answer} />
          ) : (
            <Text className="body evidence">{turn.answer}</Text>
          )}
          {turn.local === true &&
            turn.charts?.map((chart) => (
              <ReviewBars chart={chart} key={chart.currency} />
            ))}
        </View>
      )}
    </View>
  );
}
