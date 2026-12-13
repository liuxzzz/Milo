import { type FilingInboxEntry, filingCitations } from "@milo/contracts";
import { Text, View } from "@tarojs/components";
import { useCallback, useState } from "react";
import { api, describeError, openWebPage } from "./api";
import { useResource } from "./resource";
import { Action, Empty, Failure, issuerName, timestamp } from "./ui";

const dateLabel = new Date().toLocaleDateString("zh-CN", {
  month: "long",
  day: "numeric",
  weekday: "long",
});

export function Today({
  onAsk,
  onTrack,
}: {
  onAsk: (question?: string) => void;
  onTrack: () => void;
}) {
  const [scope, setScope] = useState<"unread" | "all">("unread");
  const load = useCallback(() => api.inbox(scope), [scope]);

  return (
    <>
      <View className="today-hero">
        <View aria-hidden className="hero-lines">
          <View />
          <View />
          <View />
        </View>
        <Text className="hero-date">{dateLabel}</Text>
        <Text ariaRole="heading" className="hero-title">
          今日投研
        </Text>
        <Text className="hero-description">
          看看新披露的证据，接着验证你的投资判断。
        </Text>
        <View className="actions">
          <Action onClick={() => onAsk("我的持仓有哪些？")} primary>
            问问我的持仓
          </Action>
        </View>
      </View>
      <View className="section-heading">
        <Text ariaRole="heading" className="section-title">
          披露收件箱
        </Text>
        <View className="segmented">
          <Action
            disabled={scope === "unread"}
            onClick={() => setScope("unread")}
          >
            未读
          </Action>
          <Action disabled={scope === "all"} onClick={() => setScope("all")}>
            全部
          </Action>
        </View>
      </View>
      <Inbox key={scope} load={load} onTrack={onTrack} scope={scope} />
    </>
  );
}

function Inbox({
  load,
  onTrack,
  scope,
}: {
  load: () => ReturnType<typeof api.inbox>;
  onTrack: () => void;
  scope: "unread" | "all";
}) {
  const inbox = useResource(load);
  const [busy, setBusy] = useState(false);
  const [operationError, setOperationError] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);

  async function loadMore() {
    if (busy || !inbox.data?.nextCursor) {
      return;
    }
    setBusy(true);
    setOperationError("");
    try {
      const page = await api.inbox(scope, inbox.data.nextCursor);
      inbox.setData({
        entries: [...inbox.data.entries, ...page.entries],
        nextCursor: page.nextCursor,
      });
    } catch (error) {
      setOperationError(describeError(error));
    } finally {
      setBusy(false);
    }
  }

  async function mark(entry: FilingInboxEntry) {
    if (busy) {
      return;
    }
    setBusy(true);
    setOperationError("");
    try {
      await api.readFiling(
        entry.mandateId,
        entry.filing.accession,
        entry.isRead !== true
      );
      await inbox.reload();
    } catch (error) {
      setOperationError(describeError(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <View className="stack">
      {inbox.error && <Failure message={inbox.error} retry={inbox.reload} />}
      {operationError && <Failure message={operationError} />}
      {inbox.loading && !inbox.data && (
        <Text className="muted">正在查阅披露收件箱…</Text>
      )}
      {inbox.data?.entries.length === 0 && (
        <Empty
          description="跟踪的公司有新披露并完成核对后，研究结果会出现在这里。"
          title={scope === "unread" ? "暂无未读披露" : "还没有收录的披露"}
        >
          <Action onClick={onTrack}>查看跟踪任务</Action>
        </Empty>
      )}
      {inbox.data?.entries.map((entry) => {
        const key = `${entry.mandateId}:${entry.filing.accession}`;
        return (
          <FilingCard
            busy={busy}
            entry={entry}
            expanded={expanded === key}
            key={key}
            onExpand={() => setExpanded(expanded === key ? null : key)}
            onMark={() => mark(entry)}
          />
        );
      })}
      {inbox.data?.nextCursor && (
        <Action disabled={busy} onClick={loadMore}>
          加载更多
        </Action>
      )}
    </View>
  );
}

function FilingCard({
  busy,
  entry,
  expanded,
  onExpand,
  onMark,
}: {
  busy: boolean;
  entry: FilingInboxEntry;
  expanded: boolean;
  onExpand: () => void;
  onMark: () => void;
}) {
  const { filing, isRead } = entry;
  const readStatus = isRead ? "已读" : "未读";
  const summaries = [filing.summary, filing.followUpSummary].filter(
    (summary): summary is string => Boolean(summary)
  );
  return (
    <View className="card stack">
      <View className="row between">
        <Text className="meta">{issuerName(entry.source, entry.issuerId)}</Text>
        <Text className={entry.isRead === false ? "status accent" : "status"}>
          {isRead === null ? "历史披露" : readStatus}
        </Text>
      </View>
      <Text className="card-title">{filing.title}</Text>
      <Text className="muted">
        {filing.filedOn} 发布
        {entry.collectedAt ? ` · ${timestamp(entry.collectedAt)} 收录` : ""}
      </Text>
      {filing.questionAtReview && (
        <Text className="body">{filing.questionAtReview}</Text>
      )}
      {expanded && (
        <View className="stack detail">
          {filing.thesisAtReview && (
            <Text className="muted">
              当时的投资理由：{filing.thesisAtReview.rationale}
            </Text>
          )}
          {summaries.map((summary, index) => (
            <View className="body evidence" key={summary}>
              {index > 0 && <Text className="card-title">后续复查</Text>}
              {filingCitations(summary, filing).map((part) =>
                typeof part === "string" ? (
                  <Text key={part}>{part}</Text>
                ) : (
                  <a
                    className="source-link"
                    href={part.href}
                    key={part.offset}
                    rel="noreferrer"
                    target="_blank"
                  >
                    {part.label}
                  </a>
                )
              )}
            </View>
          ))}
          <Action onClick={() => openWebPage(filing.url)}>
            打开披露原文 ↗
          </Action>
        </View>
      )}
      <View className="actions">
        <Action onClick={onExpand}>{expanded ? "收起结果" : "查看结果"}</Action>
        <Action disabled={busy} onClick={onMark}>
          {entry.isRead ? "标为未读" : "标为已读"}
        </Action>
      </View>
    </View>
  );
}
