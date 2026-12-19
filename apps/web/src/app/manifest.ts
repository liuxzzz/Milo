import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Milo · 个人投资 Agent",
    short_name: "Milo",
    description: "连接同花顺投资账本，和 Milo 聊聊你的持仓。",
    lang: "zh-CN",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#f5f3ef",
    theme_color: "#f5f3ef",
    icons: [
      { src: "/milo-192.png", sizes: "192x192", type: "image/png" },
      { src: "/milo-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}
