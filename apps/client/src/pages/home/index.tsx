import { Text, View } from "@tarojs/components";
import { useState } from "react";
import { canConnect } from "../../api";
import { Chat } from "../../chat";
import { FilingInbox } from "../../inbox";
import { Memory } from "../../memory";
import { Sources } from "../../sources";
import { Tasks } from "../../tasks";
import { ClientButton, Empty } from "../../ui";

const tabs = [
  { id: "inbox", label: "披露" },
  { id: "tasks", label: "跟踪" },
  { id: "memory", label: "记忆" },
  { id: "sources", label: "数据" },
  { id: "chat", label: "对话" },
] as const;

type Panel = (typeof tabs)[number]["id"];

export default function Home() {
  const [panel, setPanel] = useState<Panel>("inbox");
  const [conversationId, setConversationId] = useState<string | null>(null);

  function track() {
    setPanel("tasks");
  }

  if (!canConnect) {
    return (
      <View className="shell offline">
        <View className="workspace" role="main">
          <Empty
            description="请在已授权的浏览器中打开 Milo，查看私人研究与持仓。"
            title="此端尚未连接 Milo"
          />
        </View>
      </View>
    );
  }

  return (
    <View className="shell">
      <View className="rail">
        <Text className="brand-name">Milo</Text>
        <View aria-label="工作区" className="nav" role="navigation">
          {tabs.map((item) => (
            <ClientButton
              className={panel === item.id ? "nav-item active" : "nav-item"}
              current={panel === item.id}
              key={item.id}
              onClick={() => setPanel(item.id)}
            >
              {item.label}
            </ClientButton>
          ))}
        </View>
      </View>
      <View className="workspace" role="main">
        {panel === "inbox" && <FilingInbox onTrack={track} />}
        {panel === "tasks" && <Tasks />}
        {panel === "memory" && <Memory />}
        {panel === "sources" && <Sources onTrack={track} />}
        {panel === "chat" && (
          <Chat conversationId={conversationId} onSelect={setConversationId} />
        )}
      </View>
    </View>
  );
}
