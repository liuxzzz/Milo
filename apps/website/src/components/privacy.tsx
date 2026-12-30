import {
  ArrowUpRight,
  Cloud,
  HardDrive,
  LockKeyhole,
  Plus,
} from "lucide-react";
import { links } from "./links";

const privacyNotes = [
  {
    icon: LockKeyhole,
    title: "只读连接同花顺",
    body: "授权后，Milo 可以同步持仓和月报。你能随时撤销授权，Milo 无权下单。",
  },
  {
    icon: HardDrive,
    title: "在自己的电脑上复盘",
    body: "个人记忆、交易记录和复盘对话保存在本机。查财报只需公司信息。",
  },
  {
    icon: Cloud,
    title: "按需开启云端问答",
    body: "DeepSeek 会收到你的问题、近期持仓对话和必要的持仓数据。本机复盘记录不会随附。",
  },
];

export function Privacy() {
  return (
    <section
      aria-labelledby="privacy-title"
      className="site-wrap site-section grid gap-10 md:grid-cols-[0.8fr_1.2fr] md:gap-20"
      id="privacy"
    >
      <div>
        <h2 className="site-heading" id="privacy-title">
          哪些数据
          <br className="hidden md:block" />
          会离开本机？
        </h2>
        <a
          className="site-link text-success mt-4"
          href={links.privacy}
          rel="noreferrer"
          target="_blank"
        >
          查看数据与隐私说明 <ArrowUpRight aria-hidden size={16} />
        </a>
      </div>
      <dl className="grid gap-8">
        {privacyNotes.map(({ title, body, icon: Icon }) => (
          <div
            className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5"
            key={title}
          >
            <dt className="col-span-2 grid grid-cols-subgrid items-center text-lg font-medium">
              <Icon
                aria-hidden
                className="text-success"
                size={23}
                strokeWidth={1.6}
              />
              {title}
            </dt>
            <dd className="text-muted-foreground col-start-2 leading-relaxed text-balance">
              {body}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

interface Question {
  answer: string;
  link?: { url: string; label: string };
  question: string;
}

const questions: Question[] = [
  {
    question: "没有 DeepSeek 密钥也能用吗？",
    answer:
      "可以。试用版安装后选择「仅使用本机复盘」，就能记录投资原则、查看持仓分布和复盘已同步的月报。连接同花顺和获取公开财报时需要联网。",
  },
  {
    question: "可以让 Milo 每周帮我复盘吗？",
    answer:
      "可以。在「定期复盘」里开启周报，Milo 会在北京时间每周一早上 9 点核对上周的盈亏和操作习惯。你也可以只在偏离投资原则时接收提醒。缺少月报时，Milo 会提示你补齐记录。",
  },
  {
    question: "可以跟踪哪些公司的财报？",
    answer:
      "目前从同花顺股票持仓中自动匹配中芯国际、台积电、英伟达和苹果。选好公司、问题和检查频率，确认保存委托后才会开始跟踪。查询美国 SEC 披露需在主机配置 SEC_USER_AGENT。",
  },
  {
    question: "关掉网页后，Milo 还会继续跟踪吗？",
    answer:
      "会，只要运行 Milo 的电脑保持唤醒、服务正常运行。你可以选择每天或每周检查公开披露，也可以随时暂停。电脑休眠期间不会执行检查，恢复运行后再继续。",
  },
  {
    question: "可以在手机上查看复盘吗？",
    answer:
      "可以。手机和电脑通过 Tailscale 连接到同一私有网络，完成身份配置后，用手机浏览器就能访问主机上的 Milo。首次账本授权和密钥设置仍在电脑上完成。",
    link: { url: links.mobile, label: "手机连接指南" },
  },
  {
    question: "Milo 会替我做买卖决定吗？",
    answer:
      "不会。Milo 只帮你整理记录、核对证据和试算假设。试算不会修改真实持仓，财报变化也不会触发交易。投资决定始终由你自己做。",
  },
];

export function Questions() {
  return (
    <section
      className="site-wrap site-section grid items-start gap-7 md:grid-cols-[0.8fr_1.2fr] md:gap-20"
      id="faq"
    >
      <h2 className="site-heading">常见问题</h2>
      <div className="md:-mt-3">
        {questions.map(({ question, answer, link }) => (
          <details className="group border-b" key={question}>
            <summary className="hover:text-success flex cursor-pointer list-none items-center justify-between gap-5 py-5 text-base font-medium transition-colors sm:text-lg [&::-webkit-details-marker]:hidden">
              {question}
              <Plus
                aria-hidden
                className="shrink-0 transition-transform group-open:rotate-45"
                size={21}
                strokeWidth={1.7}
              />
            </summary>
            <p className="text-muted-foreground max-w-prose pb-5 leading-7">
              {answer}
              {link !== undefined && (
                <a
                  className="site-link text-success mt-1"
                  href={link.url}
                  rel="noreferrer"
                  target="_blank"
                >
                  {link.label} <ArrowUpRight aria-hidden size={16} />
                </a>
              )}
            </p>
          </details>
        ))}
      </div>
    </section>
  );
}
