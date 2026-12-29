import type { InvestmentProfileSnapshot } from "@milo/contracts";
import { Input, Text, Textarea, View } from "@tarojs/components";
import { useState } from "react";
import { api, describeError, openWebPage } from "./api";
import { useResource } from "./resource";
import { Action, Empty, Failure, issuerName } from "./ui";

export function Memory() {
  const profile = useResource(api.profile);
  const theses = useResource(api.theses);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [rationale, setRationale] = useState("");
  const [reviewQuestion, setReviewQuestion] = useState("");

  async function select(source: "sec" | "smic", issuerId: string) {
    const key = `${source}:${issuerId}`;
    if (selected === key) {
      setSelected("");
      return;
    }
    setBusy(true);
    setError("");
    setSelected(key);
    setRationale("");
    setReviewQuestion("");
    try {
      const { thesis } = await api.thesis(source, issuerId);
      setRationale(thesis?.rationale ?? "");
      setReviewQuestion(thesis?.reviewQuestion ?? "");
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setBusy(false);
    }
  }

  async function loadMore() {
    if (!theses.data?.nextCursor || busy) {
      return;
    }
    setBusy(true);
    setError("");
    try {
      const page = await api.theses(theses.data.nextCursor);
      theses.setData({
        entries: [...theses.data.entries, ...page.entries],
        nextCursor: page.nextCursor,
      });
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <View className="stack">
      <Text ariaRole="heading" className="section-title">
        投资记忆
      </Text>
      {profile.error && (
        <Failure message={profile.error} retry={profile.reload} />
      )}
      {profile.loading && !profile.data && (
        <Text className="muted">正在读取投资偏好…</Text>
      )}
      {profile.data && (
        <Profile
          key={profile.data.revision ?? "new"}
          onSave={profile.setData}
          snapshot={profile.data}
        />
      )}
      <View className="section-heading">
        <Text ariaRole="heading" className="card-title">
          已记录的投资理由
        </Text>
      </View>
      {theses.error && <Failure message={theses.error} retry={theses.reload} />}
      {error && <Failure message={error} />}
      {theses.loading && !theses.data && (
        <Text className="muted">正在读取投资理由…</Text>
      )}
      {theses.data?.entries.length === 0 && (
        <Empty
          description="你确认保存的投资理由会出现在这里，供后续披露复查时对照。"
          title="还没有投资理由"
        >
          <Action onClick={() => openWebPage("/")}>到研究工作台记录</Action>
        </Empty>
      )}
      {theses.data?.entries.map((item) => {
        const key = `${item.source}:${item.issuerId}`;
        return (
          <View className="card stack" key={key}>
            <View className="row between">
              <Text className="card-title">
                {issuerName(item.source, item.issuerId)}
              </Text>
              <Action
                disabled={busy}
                onClick={() => select(item.source, item.issuerId)}
              >
                {selected === key ? "收起" : "查看理由"}
              </Action>
            </View>
            {selected === key && rationale && (
              <Text className="body evidence">{rationale}</Text>
            )}
            {selected === key && reviewQuestion && (
              <Text className="muted">复查问题：{reviewQuestion}</Text>
            )}
          </View>
        );
      })}
      {theses.data?.nextCursor && (
        <Action disabled={busy} onClick={loadMore}>
          加载更多
        </Action>
      )}
    </View>
  );
}

function Profile({
  snapshot,
  onSave,
}: {
  snapshot: InvestmentProfileSnapshot;
  onSave: (profile: InvestmentProfileSnapshot) => void;
}) {
  const [goal, setGoal] = useState(snapshot.profile?.goal ?? "");
  const [riskPreference, setRiskPreference] = useState(
    snapshot.profile?.riskPreference ?? ""
  );
  const [horizon, setHorizon] = useState(snapshot.profile?.horizon ?? "");
  const [criteria, setCriteria] = useState(snapshot.profile?.criteria ?? "");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(!snapshot.profile);
  const [error, setError] = useState("");

  const filled = Boolean(
    goal.trim() || horizon.trim() || riskPreference.trim() || criteria.trim()
  );
  async function save() {
    if (busy) {
      return;
    }
    setBusy(true);
    setError("");
    try {
      const values = {
        horizon: horizon.trim(),
        criteria: criteria.trim(),
        ...(goal.trim() && { goal: goal.trim() }),
        ...(riskPreference.trim() && { riskPreference: riskPreference.trim() }),
      };
      const updated = await api.saveProfile({
        expectedRevision: snapshot.revision,
        profile: filled ? values : null,
      });
      setEditing(false);
      onSave(updated);
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <View className="card stack">
      <Text className="card-title">我的投资偏好</Text>
      {editing ? (
        <>
          <View className="field">
            <Text>投资目标</Text>
            <Input
              aria-label="投资目标"
              className="input"
              disabled={busy}
              maxlength={240}
              onInput={(event) => setGoal(event.detail.value)}
              placeholder="例如，为退休生活积累资金"
              value={goal}
            />
          </View>
          <View className="field">
            <Text>投资期限</Text>
            <Input
              aria-label="投资期限"
              className="input"
              disabled={busy}
              maxlength={240}
              onInput={(event) => setHorizon(event.detail.value)}
              placeholder="例如：以三到五年为周期"
              value={horizon}
            />
          </View>
          <View className="field">
            <Text>风险偏好</Text>
            <Input
              aria-label="风险偏好"
              className="input"
              disabled={busy}
              maxlength={240}
              onInput={(event) => setRiskPreference(event.detail.value)}
              placeholder="例如，单账户最大回撤不超过 15%"
              value={riskPreference}
            />
          </View>
          <View className="field">
            <Text>看重的条件</Text>
            <Textarea
              aria-label="看重的条件"
              className="input textarea"
              disabled={busy}
              maxlength={2000}
              onInput={(event) => setCriteria(event.detail.value)}
              placeholder="例如：关注经营现金流和资本配置"
              value={criteria}
            />
          </View>
          {error && <Failure message={error} />}
          <View className="actions">
            <Action
              disabled={busy || !(filled || snapshot.profile)}
              onClick={save}
              primary
            >
              {busy ? "保存中…" : "保存偏好"}
            </Action>
          </View>
        </>
      ) : (
        <>
          {snapshot.profile?.goal && (
            <Text className="body">投资目标：{snapshot.profile.goal}</Text>
          )}
          {snapshot.profile?.riskPreference && (
            <Text className="body">
              风险偏好：{snapshot.profile.riskPreference}
            </Text>
          )}
          {snapshot.profile?.horizon && (
            <Text className="body">投资期限：{snapshot.profile.horizon}</Text>
          )}
          {snapshot.profile?.criteria && (
            <Text className="body evidence">
              看重的条件：{snapshot.profile.criteria}
            </Text>
          )}
          <View className="actions">
            <Action onClick={() => setEditing(true)}>编辑偏好</Action>
          </View>
        </>
      )}
    </View>
  );
}
