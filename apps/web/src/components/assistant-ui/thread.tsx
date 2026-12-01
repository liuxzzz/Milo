"use client";

import {
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAui,
  useAuiState,
} from "@assistant-ui/react";
import { MarkdownTextPrimitive } from "@assistant-ui/react-markdown";
import type { ConversationDirectory } from "@milo/contracts";
import { issuerName } from "@milo/domain";
import {
  ArrowUp,
  ArrowUpRight,
  AudioLines,
  ChartNoAxesColumnIncreasing,
  FileText,
  ScanLine,
  Square,
  Telescope,
} from "lucide-react";
import {
  type ChangeEvent,
  Children,
  isValidElement,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
} from "react";
import remarkGfm from "remark-gfm";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { maxQuestionLength, readDraft, writeDraft } from "./chat-session";

const ipv4Host = /^[\d.]+$/u;
const trailingDot = /\.$/u;
const ledgerAuthLabel = "在这台电脑授权同花顺";

function linkText(children: ReactNode): string {
  return Children.toArray(children)
    .map((child) => {
      if (isValidElement<{ children?: ReactNode }>(child)) {
        return linkText(child.props.children);
      }
      return typeof child === "string" ? child : "";
    })
    .join("");
}

function SourceLink({
  href,
  children,
}: {
  href?: string | undefined;
  children?: ReactNode;
}) {
  if (href === "/api/ledger/connect") {
    return <a href={href}>{ledgerAuthLabel}</a>;
  }
  if (linkText(children).trim() === ledgerAuthLabel) {
    return children;
  }
  if (!href?.startsWith("https://")) {
    return children;
  }
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return children;
  }
  const host = url.hostname.replace(trailingDot, "");
  if (
    !(
      url.protocol === "https:" &&
      host.includes(".") &&
      !url.username &&
      !url.password &&
      !url.port
    ) ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    ipv4Host.test(host) ||
    (typeof window !== "undefined" &&
      host === window.location.hostname.replace(trailingDot, ""))
  ) {
    return children;
  }
  return (
    <a
      href={url.href}
      referrerPolicy="no-referrer"
      rel="noopener noreferrer"
      target="_blank"
    >
      {children}
    </a>
  );
}
function ChatTable({ children }: { children?: ReactNode }) {
  return (
    <section
      aria-label="回答中的表格"
      className="border-border focus-visible:outline-ring my-4 max-w-full overflow-x-auto rounded-md border focus-visible:outline-2"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users scroll wide tables with the arrow keys.
      tabIndex={0}
    >
      <table className="[&_thead]:bg-secondary [&_td]:border-border w-max min-w-full border-collapse text-left text-sm leading-6 tabular-nums [&_td]:max-w-80 [&_td]:border-t [&_td]:px-3 [&_td]:py-2 [&_td]:align-top [&_th]:px-3 [&_th]:py-2 [&_th]:font-medium [&_th]:whitespace-nowrap">
        {children}
      </table>
    </section>
  );
}
const markdownComponents = { a: SourceLink, table: ChatTable };
const remarkPlugins = [remarkGfm];
const disallowedElements = ["img"];

function MarkdownText() {
  return (
    <MarkdownTextPrimitive
      className={cn(
        "min-w-0 text-base leading-7 wrap-anywhere",
        "[&_a:focus-visible]:outline-ring [&_a]:rounded-sm [&_a]:underline [&_a]:underline-offset-4 [&_a:focus-visible]:outline-2",
        "[&_blockquote]:border-border [&_blockquote]:text-muted-foreground [&_blockquote]:my-4 [&_blockquote]:border-l-2 [&_blockquote]:pl-4",
        "[&_h1]:mt-5 [&_h1]:mb-2 [&_h1]:text-xl [&_h1]:font-semibold [&_h2]:mt-5 [&_h2]:mb-2 [&_h2]:text-lg [&_h2]:font-semibold [&_h3]:mt-3 [&_h3]:font-medium",
        "[&_pre]:bg-secondary [&_li]:my-1 [&_ol]:my-3 [&_ol]:list-decimal [&_ol]:pl-6 [&_p]:my-2 [&_pre]:my-3 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:p-3 [&_pre]:text-sm",
        "[&_ul]:my-3 [&_ul]:list-disc [&_ul]:pl-6 [&>:first-child]:mt-0 [&>:last-child]:mb-0"
      )}
      components={markdownComponents}
      disallowedElements={disallowedElements}
      remarkPlugins={remarkPlugins}
      skipHtml
      smooth={false}
    />
  );
}

function ConversationMessage({ user }: { user: boolean }) {
  return (
    <MessagePrimitive.Root className={user ? "flex justify-end py-2" : "py-4"}>
      {user ? (
        <div className="bg-secondary max-w-[90%] rounded-2xl rounded-br-md px-4 py-2.5 text-base leading-7 wrap-anywhere whitespace-pre-wrap">
          <span className="sr-only">你：</span>
          <MessagePrimitive.Parts />
        </div>
      ) : (
        <>
          <p className="text-muted-foreground mb-1.5 text-sm font-medium">
            Milo
          </p>
          <MessagePrimitive.Parts>
            {({ part }) => (part.type === "text" ? <MarkdownText /> : null)}
          </MessagePrimitive.Parts>
        </>
      )}
    </MessagePrimitive.Root>
  );
}

function Composer({ running, id }: { running: boolean; id: string }) {
  const aui = useAui();
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const draft = readDraft(id);
    if (draft && !aui.composer.getState().text) {
      aui.composer.setText(draft);
    }
  }, [aui, id]);
  const saveDraft = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) =>
      writeDraft(event.target.value, id),
    [id]
  );
  const refocus = useCallback(
    () => requestAnimationFrame(() => input.current?.focus()),
    []
  );
  return (
    <ComposerPrimitive.Root className="chat-composer flex min-w-0 items-end gap-2 rounded-2xl border px-3 py-3 sm:px-4">
      <ComposerPrimitive.Input
        addAttachmentOnPaste={false}
        aria-label="投资问题"
        className="placeholder:text-muted-foreground max-h-40 min-h-11 min-w-0 flex-1 resize-none bg-transparent px-1 py-2 text-base leading-7 outline-none"
        maxLength={maxQuestionLength}
        onChange={saveDraft}
        placeholder="问 Milo，或交给我一项跟踪任务…"
        ref={input}
        rows={1}
        submitMode="enter"
        unstable_insertNewlineOnTouchEnter
      />
      {running ? (
        <ComposerPrimitive.Cancel asChild>
          <Button
            aria-label="停止回答"
            className="size-11 shrink-0 rounded-full"
            onClick={refocus}
            size="icon"
            type="button"
          >
            <Square aria-hidden="true" className="size-4 fill-current" />
          </Button>
        </ComposerPrimitive.Cancel>
      ) : (
        <ComposerPrimitive.Send asChild>
          <Button
            aria-label="发送问题"
            className="size-11 shrink-0 rounded-full"
            onClick={refocus}
            size="icon"
            type="submit"
          >
            <ArrowUp aria-hidden="true" className="size-5" />
          </Button>
        </ComposerPrimitive.Send>
      )}
    </ComposerPrimitive.Root>
  );
}

type Tracking = ConversationDirectory["tracking"];
const starters = [
  {
    icon: ChartNoAxesColumnIncreasing,
    label: "查看我的持仓",
    question: "我目前有哪些持仓？",
  },
  {
    icon: FileText,
    label: "梳理投资判断",
    question: "帮我梳理已保存的投资判断。",
  },
  {
    icon: Telescope,
    label: "查看跟踪委托",
    question: "我现在有哪些跟踪委托？",
  },
];

function ResearchStart({ id, tracking }: { id: string; tracking: Tracking }) {
  const aui = useAui();
  const suggest = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      const question = event.currentTarget.value;
      aui.composer.setText(question);
      writeDraft(question, id);
      document
        .querySelector<HTMLTextAreaElement>('textarea[name="input"]')
        ?.focus();
    },
    [aui, id]
  );
  return (
    <div className="research-start">
      <header className="start-heading">
        <div>
          <div className="agent-signature">
            <AudioLines size={16} />
            Milo
          </div>
          <h1>今天想研究什么？</h1>
          <p>一起看持仓、梳理投资判断，或持续跟踪一家公司的披露。</p>
        </div>
        <div aria-hidden="true" className="research-print">
          <div className="print-sheet back" />
          <div className="print-sheet mid" />
          <div className="print-sheet front">
            <div className="print-rule" />
            <div className="print-bars">
              <i />
              <i />
              <i />
              <i />
              <i />
            </div>
          </div>
        </div>
      </header>
      <div className="starters">
        {starters.map(({ icon: Icon, label, question }) => (
          <button key={label} onClick={suggest} type="button" value={question}>
            <Icon size={19} />
            <span>{label}</span>
            <ArrowUpRight size={14} />
          </button>
        ))}
      </div>
      {tracking.length > 0 && (
        <section aria-label="正在跟踪" className="tracking-section">
          <h2>
            <ScanLine size={15} />
            正在跟踪
          </h2>
          {tracking.map((row) => (
            <button
              key={row.id}
              onClick={suggest}
              type="button"
              value={`请查看编号 ${row.id} 的跟踪委托及最近结果。`}
            >
              <span>{issuerName(row)}</span>
              <span className="tracking-question">{row.question}</span>
              <small>{row.cadence === "daily" ? "每日" : "每周"}</small>
            </button>
          ))}
        </section>
      )}
    </div>
  );
}

interface ThreadProps {
  error: string;
  id: string;
  notice: string;
  onOlder: (() => Promise<void>) | undefined;
  onRetry: () => Promise<void>;
  paging: boolean;
  ready: boolean;
  recoveredDraft: { question: string } | null;
  retryLabel: string;
  tracking: Tracking;
}
export function MiloThread({
  id,
  tracking,
  ready,
  error,
  notice,
  onRetry,
  retryLabel,
  onOlder,
  paging,
  recoveredDraft,
}: ThreadProps) {
  const empty = useAuiState((state) => state.thread.isEmpty);
  const running = useAuiState((state) => state.thread.isRunning);
  const status = running ? "Milo 正在回答…" : notice;
  const aui = useAui();
  useEffect(() => {
    if (recoveredDraft && !aui.composer.getState().text) {
      aui.composer.setText(recoveredDraft.question);
    }
  }, [aui, recoveredDraft]);
  return (
    <ThreadPrimitive.Root className={cn("milo-chat", empty && "empty-chat")}>
      {empty && (
        <div className="start-scroll">
          {ready ? (
            <ResearchStart id={id} tracking={tracking} />
          ) : (
            <p className="workspace-loading" role="status">
              {error ? "无法读取对话" : "正在读取对话…"}
            </p>
          )}
        </div>
      )}
      <ThreadPrimitive.Viewport
        aria-label="对话记录"
        className={cn("message-viewport", empty && "hidden")}
        scrollToBottomOnInitialize
      >
        <div className="message-column">
          {onOlder ? (
            <Button
              disabled={paging}
              onClick={onOlder}
              type="button"
              variant="outline"
            >
              加载更早的消息
            </Button>
          ) : null}
          <ThreadPrimitive.Messages>
            {({ message }) =>
              message.parts.length ? (
                <ConversationMessage user={message.role === "user"} />
              ) : null
            }
          </ThreadPrimitive.Messages>
        </div>
      </ThreadPrimitive.Viewport>
      <div className="compose-area">
        <div className="compose-column">
          <p
            aria-live="polite"
            className="text-muted-foreground mb-2 px-1 text-sm leading-6 empty:hidden"
          >
            {status}
          </p>
          {error && !running && (
            <div className="mb-2 flex flex-wrap items-center gap-x-3 px-1">
              <p className="text-muted-foreground text-sm" role="status">
                {error}
              </p>
              <Button
                className="min-h-11 px-1 text-sm underline"
                onClick={onRetry}
                type="button"
                variant="link"
              >
                {retryLabel}
              </Button>
            </div>
          )}
          <Composer id={id} running={running} />
        </div>
      </div>
    </ThreadPrimitive.Root>
  );
}
