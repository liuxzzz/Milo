import type { FilingSource, Mandate } from "@milo/contracts";
import { Input, Text, Textarea, View } from "@tarojs/components";
import { useRef, useState } from "react";
import { api, describeError, newRequestId } from "./api";
import { useResource } from "./resource";
import { Action, Empty, Failure, issuerName, timestamp } from "./ui";

const labels = { active: "跟踪中", paused: "已暂停", stopped: "已结束" };

export function Tasks() {
  const tasks = useResource(api.mandates);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  async function change(mandate: Mandate) {
    if (busy || mandate.status === "stopped") {
      return;
    }
    setBusy(mandate.id);
    setError("");
    try {
      const result = await api.changeMandate(
        mandate.id,
        mandate.status === "active" ? "pause" : "resume"
      );
      tasks.setData(
        (previous) =>
          previous && {
            ...previous,
            mandates: previous.mandates.map((item) =>
              item.id === result.mandate.id ? result.mandate : item
            ),
          }
      );
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setBusy("");
    }
  }

  return (
    <View className="stack">
      <View className="section-heading">
        <Text ariaRole="heading" className="section-title">
          跟踪任务
        </Text>
        <Action
          disabled={!tasks.data?.enabledSources.length}
          onClick={() => setCreating(!creating)}
          primary
        >
          {creating ? "取消新建" : "新建跟踪"}
        </Action>
      </View>
      {creating && tasks.data && (
        <TaskForm
          onSaved={() => {
            setCreating(false);
            void tasks.reload();
          }}
          sources={tasks.data.enabledSources}
        />
      )}
      {tasks.error && <Failure message={tasks.error} retry={tasks.reload} />}
      {error && <Failure message={error} />}
      {tasks.loading && !tasks.data && (
        <Text className="muted">正在读取跟踪任务…</Text>
      )}
      {tasks.data && !tasks.data.workerConfigured && (
        <Text className="notice">
          当前可跟踪中芯国际。配置 SEC 来源后，可跟踪美国 SEC 发行人。
        </Text>
      )}
      {!creating && tasks.data?.mandates.length === 0 && (
        <Empty
          description="告诉 Milo 你关心哪家公司，以及希望用下一份披露验证的问题。"
          title="还没有跟踪任务"
        />
      )}
      {tasks.data?.mandates.map((task) => (
        <View className="card stack" key={task.id}>
          <View className="row between">
            <Text className="meta">
              {issuerName(task.source, task.issuerId)}
            </Text>
            <Text
              className={task.status === "active" ? "status accent" : "status"}
            >
              {labels[task.status]}
            </Text>
          </View>
          <Text className="card-title">{task.question}</Text>
          <Text className="muted">
            {task.cadence === "daily" ? "每天检查" : "每周检查"}
            {task.checkedAt
              ? ` · 上次成功 ${timestamp(task.checkedAt)}`
              : " · 尚未完成检查"}
          </Text>
          {task.nextCheckAt && task.status === "active" && (
            <Text className="muted">
              下次检查 {timestamp(task.nextCheckAt)}
            </Text>
          )}
          {task.lastCheckFailed && (
            <Text className="error-text">最近一次检查失败</Text>
          )}
          {task.status !== "stopped" && (
            <View className="actions">
              <Action disabled={Boolean(busy)} onClick={() => change(task)}>
                {task.status === "active" ? "暂停跟踪" : "恢复跟踪"}
              </Action>
            </View>
          )}
        </View>
      ))}
    </View>
  );
}

function TaskForm({
  sources,
  onSaved,
}: {
  sources: FilingSource[];
  onSaved: () => void;
}) {
  const [source, setSource] = useState<FilingSource>(
    sources.includes("smic") ? "smic" : "sec"
  );
  const [cik, setCik] = useState("");
  const [question, setQuestion] = useState("");
  const [cadence, setCadence] = useState<"daily" | "weekly">("weekly");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const prior = useRef<{ fingerprint: string; requestId: string } | null>(null);

  async function save() {
    if (busy || !question.trim()) {
      return;
    }
    const data = {
      source,
      issuerId: source === "smic" ? "688981" : cik.trim(),
      question: question.trim(),
      cadence,
    };
    const fingerprint = JSON.stringify(data);
    const requestId =
      prior.current?.fingerprint === fingerprint
        ? prior.current.requestId
        : newRequestId();
    prior.current = { fingerprint, requestId };
    setBusy(true);
    setError("");
    try {
      await api.createMandate({ ...data, requestId });
      onSaved();
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <View className="card stack">
      {sources.length === 1 ? (
        <Text className="card-title">
          {source === "smic" ? "中芯国际" : "SEC 发行人"}
        </Text>
      ) : (
        <View className="actions">
          {sources.map((item) => (
            <Action
              disabled={busy}
              key={item}
              onClick={() => setSource(item)}
              pressed={source === item}
            >
              {item === "smic" ? "中芯国际" : "SEC 发行人"}
            </Action>
          ))}
        </View>
      )}
      {source === "sec" && (
        <View className="field">
          <Text>发行人 CIK</Text>
          <Input
            aria-label="发行人 CIK"
            className="input"
            disabled={busy}
            maxlength={10}
            onInput={(event) => setCik(event.detail.value)}
            type="number"
            value={cik}
          />
        </View>
      )}
      <View className="field">
        <Text>跟踪问题</Text>
        <Textarea
          aria-label="跟踪问题"
          className="input textarea"
          disabled={busy}
          maxlength={2000}
          onInput={(event) => setQuestion(event.detail.value)}
          placeholder="例如：毛利率变化是否与产能利用率有关？"
          value={question}
        />
      </View>
      <View className="actions">
        <Action
          disabled={busy}
          onClick={() => setCadence("weekly")}
          pressed={cadence === "weekly"}
        >
          每周检查
        </Action>
        <Action
          disabled={busy}
          onClick={() => setCadence("daily")}
          pressed={cadence === "daily"}
        >
          每天检查
        </Action>
      </View>
      {error && <Failure message={error} />}
      <View className="actions">
        <Action
          disabled={
            busy || !question.trim() || (source === "sec" && !cik.trim())
          }
          onClick={save}
          primary
        >
          {busy ? "保存中…" : "开始跟踪"}
        </Action>
      </View>
    </View>
  );
}
