import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import icon from "@/assets/icon.svg";
import "./site.css";

export const metadata: Metadata = {
  icons: { icon: icon.src },
};

export const viewport: Viewport = { themeColor: "#f5f3ef" };

export default function SiteLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
