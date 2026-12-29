import { Text, View } from "@tarojs/components";
import { api, openWebPage } from "./api";
import { useResource } from "./resource";
import { Action, Failure, timestamp } from "./ui";

export function Sources({ onTrack }: { onTrack: () => void }) {
  const ledger = useResource(api.ledgerStatus);
  const mandates = useResource(api.mandates);
  return (
    <View className="stack">
      <Text ariaRole="heading" className="section-title">
        数据来源
      </Text>
      <View className="card stack">
        <Text className="card-title">持仓快照</Text>
        {ledger.error && (
          <Failure message={ledger.error} retry={ledger.reload} />
        )}
        {ledger.loading && !ledger.data && (
          <Text className="muted">正在查看已导入的账本…</Text>
        )}
        {ledger.data && (
          <Text className="body">
            {ledger.data.importedAt
              ? `${ledger.data.source === "csv" ? "CSV" : "同花顺"} · ${ledger.data.holdingCount} 项持仓 · ${timestamp(ledger.data.importedAt)}`
              : "尚未导入持仓"}
          </Text>
        )}
        <View className="actions">
          <Action onClick={() => openWebPage("/")}>打开 Milo 首页 ↗</Action>
          <Action disabled={ledger.loading} onClick={ledger.reload}>
            重新读取
          </Action>
        </View>
      </View>
      <View className="card stack">
        <Text className="card-title">公开财报</Text>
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
