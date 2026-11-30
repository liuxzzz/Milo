import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "Milo · 开源个人投资 Agent",
    template: "%s · Milo",
  },
  description: "查看个人持仓，委托 Milo 持续跟踪投资判断与公司披露。",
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
