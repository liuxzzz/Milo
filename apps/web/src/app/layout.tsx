import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "Milo · 开源个人投资 Agent",
    template: "%s · Milo",
  },
  description: "连接同花顺投资账本，和 Milo 聊聊你的持仓。",
  appleWebApp: { capable: true, title: "Milo" },
};

export const viewport: Viewport = {
  viewportFit: "cover",
  themeColor: "#f5f3ef",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
