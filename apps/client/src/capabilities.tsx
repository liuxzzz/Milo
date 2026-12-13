import { Text, View } from "@tarojs/components";
import { api, openWebPage } from "./api";
import { useResource } from "./resource";
import { Action, Failure, timestamp } from "./ui";

export function Capabilities({ onTrack }: { onTrack: () => void }) {
  const accounts = useResource(api.accounts);
  const mandates = useResource(api.mandates);
  return (
    <View className="stack">
      <Text ariaRole="heading" className="section-title">
        能力
      </Text>
      <View className="card stack">
        <Text className="card-title">持仓账本</Text>
        <Text className="muted">
          从同花顺只读导入持仓，供对话和个人研究使用。
        </Text>
        {accounts.error && (
          <Failure message={accounts.error} retry={accounts.reload} />
        )}
        {accounts.loading && !accounts.data && (
          <Text className="muted">正在查看已导入的账本…</Text>
        )}
        {accounts.data && (
          <Text className="body">
            {accounts.data.importedAt
              ? `已导入 ${accounts.data.accounts.length} 个账本 · ${timestamp(accounts.data.importedAt)}`
              : "尚未导入持仓"}
          </Text>
        )}
        <View className="actions">
          <Action onClick={() => openWebPage("/")}>打开持仓导入 ↗</Action>
        </View>
      </View>
      <View className="card stack">
        <Text className="card-title">公开财报</Text>
        <Text className="muted">
          按跟踪问题核对公司披露，保留可追溯的原文。
        </Text>
        {mandates.error && (
          <Failure message={mandates.error} retry={mandates.reload} />
        )}
        {mandates.loading && !mandates.data && (
          <Text className="muted">正在查看可用的披露来源…</Text>
        )}
        {mandates.data && (
          <Text className="body">
            {mandates.data.enabledSources
              .map((source) =>
                source === "smic" ? "中芯国际投资者关系" : "美国 SEC"
              )
              .join(" · ") || "暂无可用来源"}
          </Text>
        )}
        <View className="actions">
          <Action onClick={onTrack}>查看跟踪任务</Action>
        </View>
      </View>
    </View>
  );
}
