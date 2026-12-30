import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  Download,
} from "lucide-react";
import type { Metadata } from "next";
import Image from "next/image";
import miloDesk from "@/assets/milo-desk.svg";
import { Examples } from "@/components/examples";
import { links } from "@/components/links";
import { Privacy, Questions } from "@/components/privacy";

const title = "Milo · 你的个人投资 Agent";
const description =
  "Milo 是开源的个人投资 Agent。在自己的电脑上复盘同花顺账本，按你确认的投资原则核对持仓，持续跟踪财报并查阅原文。";

export const metadata: Metadata = {
  title: { absolute: title },
  description,
  openGraph: {
    title,
    description,
    locale: "zh_CN",
    type: "website",
    siteName: "Milo",
  },
};

const navigation = [
  ["#examples", "使用场景"],
  ["#privacy", "数据隐私"],
  ["#faq", "常见问题"],
] as const;

function Brand() {
  return (
    <a
      aria-label="Milo，回到顶部"
      className="inline-flex min-h-11 w-fit items-center"
      href="#top"
    >
      <span className="milo-signature">Milo</span>
    </a>
  );
}

function Header() {
  return (
    <header className="site-wrap flex h-18 items-center justify-between gap-3 md:grid md:h-21 md:grid-cols-[1fr_auto_1fr]">
      <Brand />
      <nav aria-label="官网导航" className="hidden gap-8 md:flex lg:gap-10">
        {navigation.map(([href, label]) => (
          <a className="site-link" href={href} key={href}>
            {label}
          </a>
        ))}
      </nav>
      <div className="flex items-center justify-end gap-4 sm:gap-7">
        <a
          className="site-link"
          href={links.repository}
          rel="noreferrer"
          target="_blank"
        >
          GitHub <ArrowUpRight aria-hidden size={16} />
        </a>
        <a className="site-button h-11 px-5 text-sm" href="#download">
          下载 Milo
        </a>
      </div>
    </header>
  );
}

function DownloadButton({ label }: { label: string }) {
  return (
    <a
      className="site-button site-action"
      href={links.download}
      rel="noreferrer"
    >
      <Download aria-hidden />
      {label}
    </a>
  );
}

function Hero() {
  return (
    <section
      aria-labelledby="welcome"
      className="site-wrap site-hero grid items-center lg:grid-cols-[0.86fr_1.14fr]"
    >
      <div className="relative z-10">
        <a
          className="group text-success inline-flex min-h-11 items-center gap-2.5 text-sm"
          href={links.release}
          rel="noreferrer"
          target="_blank"
        >
          <span className="border-success/25 bg-success/5 rounded-md border px-2 py-0.5 font-mono text-xs font-medium">
            {links.version}
          </span>
          开源 · 本机运行
          <ArrowUpRight
            aria-hidden
            className="transition-transform motion-safe:group-hover:translate-x-0.5 motion-safe:group-hover:-translate-y-0.5"
            size={15}
          />
        </a>
        <h1 className="site-title mt-5" id="welcome">
          你的个人
          <br />
          投资 <em>Agent.</em>
        </h1>
        <p className="site-lead mt-6 max-w-[26em] text-balance">
          Milo 记住你的投资原则，按计划
          <span className="whitespace-nowrap">复盘同花顺账本。</span>
          <span className="xl:block">
            新财报发布后，帮你核对当初买入的理由是否还成立。
          </span>
        </p>
        <div className="mt-8 flex flex-wrap items-center gap-3 sm:gap-4">
          <DownloadButton label="下载 Mac 版" />
          <a className="site-button site-action site-outline" href="#examples">
            体验示例 <ArrowDown aria-hidden />
          </a>
        </div>
        <p className="text-muted-foreground mt-4 text-[13px]">
          适用于 Apple Silicon · 需要 Docker Desktop
        </p>
      </div>
      <div className="site-illustration">
        <Image
          alt="Milo 的投资书桌上，一台微笑的电脑旁摆着账本和财报。"
          className="h-auto w-full"
          preload
          src={miloDesk}
          unoptimized
        />
      </div>
    </section>
  );
}

function DownloadSection() {
  return (
    <section className="site-wrap site-section text-center" id="download">
      <h2 className="site-heading">在本机运行 Milo</h2>
      <p className="text-muted-foreground mt-4 text-balance">
        <span className="block sm:inline">Apple Silicon Mac 试用版</span>
        <span className="hidden sm:inline"> · </span>
        需要 Docker Desktop 和 Compose 2.24.4 或更高版本
      </p>
      <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
        <DownloadButton label={`下载 ${links.version}`} />
        <a
          className="site-button site-action site-outline"
          href={links.installation}
          rel="noreferrer"
          target="_blank"
        >
          <BookOpen aria-hidden />
          安装指南
        </a>
      </div>
      <p className="text-muted-foreground mt-5 text-[13px] text-balance">
        试用包约 295 MB，未经 Apple 签名或公证。
        <span className="block sm:inline">安装前请核对校验值。</span>
      </p>
      <div className="mt-1 flex flex-wrap items-center justify-center gap-x-2 sm:gap-x-7">
        <a className="site-link" href={links.checksum} rel="noreferrer">
          校验文件 <ArrowDown aria-hidden size={15} />
        </a>
        <a
          className="site-link"
          href={links.upgrade}
          rel="noreferrer"
          target="_blank"
        >
          旧版升级 <ArrowUpRight aria-hidden size={15} />
        </a>
        <a
          className="site-link"
          href={links.source}
          rel="noreferrer"
          target="_blank"
        >
          从源码安装 <ArrowUpRight aria-hidden size={15} />
        </a>
      </div>
    </section>
  );
}

export default function HomePage() {
  return (
    <div className="milo-site" id="top">
      <a
        className="bg-foreground text-background sr-only z-20 rounded-lg p-3 focus:not-sr-only focus:absolute focus:top-2 focus:left-3"
        href="#welcome"
      >
        跳到正文
      </a>
      <Header />
      <main>
        <Hero />
        <Examples />
        <Privacy />
        <Questions />
        <DownloadSection />
      </main>
      <footer className="site-wrap flex flex-wrap items-center justify-between gap-x-5 gap-y-2 border-t py-7">
        <Brand />
        <a
          className="site-link font-mono text-xs"
          href={links.license}
          rel="noreferrer"
          target="_blank"
        >
          AGPL-3.0 <ArrowUpRight aria-hidden size={14} />
        </a>
        <a className="site-link" href="#top">
          回到顶部 <ArrowUp aria-hidden size={15} />
        </a>
      </footer>
    </div>
  );
}
