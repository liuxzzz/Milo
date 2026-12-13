import { Text, View } from "@tarojs/components";
import { useState } from "react";
import { canConnect } from "../../api";
import { Capabilities } from "../../capabilities";
import { Chat } from "../../chat";
import { Memory } from "../../memory";
import { Tasks } from "../../tasks";
import { Today } from "../../today";
import { Action, ClientButton, Empty } from "../../ui";

const tabs = [
  { id: "today", label: "今日" },
  { id: "tasks", label: "任务" },
  { id: "memory", label: "记忆" },
  { id: "capabilities", label: "能力" },
] as const;
type Panel = (typeof tabs)[number]["id"] | "chat";

const offlineTitles: Record<Panel, string> = {
  today: "今日投研",
  tasks: "跟踪任务",
  memory: "投资记忆",
  capabilities: "能力",
  chat: "对话",
};

export default function Home() {
  const [panel, setPanel] = useState<Panel>("today");
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [question, setQuestion] = useState("");

  function ask(prompt = "") {
    if (prompt) {
      setConversationId(null);
    }
    setQuestion(prompt);
    setPanel("chat");
  }

  function selectConversation(id: string | null) {
    setQuestion("");
    setConversationId(id);
  }

  function track() {
    setPanel("tasks");
  }

  return (
    <View className="shell">
      <View className="rail">
        <View className="brand">
          <Text aria-hidden className="brand-mark">
            m.
          </Text>
          <View>
            <Text className="brand-name">Milo</Text>
            <Text className="brand-label">个人投资助理</Text>
          </View>
        </View>
        <View aria-label="工作区" className="nav" role="navigation">
          {tabs.map((item) => (
            <ClientButton
              className={panel === item.id ? "nav-item active" : "nav-item"}
              current={panel === item.id}
              key={item.id}
              onClick={() => setPanel(item.id)}
            >
              <View aria-hidden className={`nav-icon icon-${item.id}`} />
              <Text>{item.label}</Text>
            </ClientButton>
          ))}
        </View>
        <View className="rail-chat">
          <Action onClick={() => ask()} primary>
            问问 Milo
          </Action>
        </View>
      </View>
      <View className="workspace" role="main">
        {!canConnect && (
          <View className="stack">
            <Text ariaRole="heading" className="section-title">
              {offlineTitles[panel]}
            </Text>
            <Empty
              description="在已授权的浏览器打开 Milo，即可访问私人研究与持仓。"
              title="此端尚未连接 Milo"
            />
          </View>
        )}
        {canConnect && panel === "today" && (
          <Today onAsk={ask} onTrack={track} />
        )}
        {canConnect && panel === "tasks" && <Tasks />}
        {canConnect && panel === "memory" && <Memory />}
        {canConnect && panel === "capabilities" && (
          <Capabilities onTrack={track} />
        )}
        {canConnect && panel === "chat" && (
          <Chat
            conversationId={conversationId}
            initialQuestion={question}
            onSelect={selectConversation}
          />
        )}
      </View>
    </View>
  );
}
