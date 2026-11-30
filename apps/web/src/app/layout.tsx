import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "Milo · 开源个人投资 Agent",
    template: "%s · Milo",
  },
  description: "与 Milo 对话，查看个人持仓，核对财报并追问投资问题。",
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
