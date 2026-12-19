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
        <Text className="card-title">持仓与交易流水</Text>
        <Text className="muted">
          在首页的「导入持仓快照」中选择同花顺只读同步或 CSV
          文件。在「交易流水」中导入成交 CSV 后，就可以用本机复盘核对盈亏。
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
              ? `${accounts.data.source === "csv" ? "CSV" : "同花顺"} · 已导入 ${accounts.data.accounts.length} 个账户 · ${timestamp(accounts.data.importedAt)}`
              : "尚未导入持仓"}
          </Text>
        )}
        <View className="actions">
          <Action onClick={() => openWebPage("/")}>打开首页导入 ↗</Action>
          <Action disabled={accounts.loading} onClick={accounts.reload}>
            刷新快照
          </Action>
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
