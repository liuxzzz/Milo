"use client";

import {
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAui,
  useAuiState,
} from "@assistant-ui/react";
import { MarkdownTextPrimitive } from "@assistant-ui/react-markdown";
import { ArrowUp, Square } from "lucide-react";
import {
  type ChangeEvent,
  Children,
  isValidElement,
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

function Composer({ running }: { running: boolean }) {
  const aui = useAui();
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const draft = readDraft();
    if (draft && !aui.composer.getState().text) {
      aui.composer.setText(draft);
    }
  }, [aui]);
  const saveDraft = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) => writeDraft(event.target.value),
    []
  );
  const refocus = useCallback(
    () => requestAnimationFrame(() => input.current?.focus()),
    []
  );
  return (
    <ComposerPrimitive.Root className="border-input bg-background focus-within:border-foreground flex min-w-0 items-end gap-2 rounded-2xl border px-3 py-2 sm:px-4">
      <ComposerPrimitive.Input
        addAttachmentOnPaste={false}
        aria-label="投资问题"
        className="placeholder:text-muted-foreground max-h-40 min-h-11 min-w-0 flex-1 resize-none bg-transparent px-1 py-2 text-base leading-7 outline-none"
        maxLength={maxQuestionLength}
        onChange={saveDraft}
        placeholder="问 Milo 一个投资问题…"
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

export function MiloThread({
  error,
  notice,
  onRetry,
}: {
  error: string;
  notice: string;
  onRetry: () => Promise<void>;
}) {
  const empty = useAuiState((state) => state.thread.isEmpty);
  const running = useAuiState((state) => state.thread.isRunning);
  const status = running ? "Milo 正在回答…" : notice;
  return (
    <ThreadPrimitive.Root className="milo-chat mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col">
      <header
        className={cn(
          "flex shrink-0 items-center gap-3",
          empty ? "mt-auto pb-5 sm:pb-6" : "border-border border-b pb-3 sm:pb-4"
        )}
      >
        <span
          aria-hidden="true"
          className="border-foreground grid size-9 shrink-0 place-items-center rounded-lg border text-xl leading-none font-medium"
        >
          m.
        </span>
        <h1 className="text-xl leading-none font-medium tracking-tight">
          Milo
        </h1>
        <span className="text-muted-foreground ml-auto text-sm">
          个人投资 Agent
        </span>
      </header>
      <ThreadPrimitive.Viewport
        aria-label="对话记录"
        className={cn(
          "min-h-0 overflow-y-auto",
          empty ? "hidden" : "flex-1 py-3 sm:py-6"
        )}
        scrollToBottomOnInitialize
      >
        <ThreadPrimitive.Messages>
          {({ message }) =>
            message.parts.length ? (
              <ConversationMessage user={message.role === "user"} />
            ) : null
          }
        </ThreadPrimitive.Messages>
      </ThreadPrimitive.Viewport>
      <div className={cn("shrink-0", empty ? "mb-auto" : "pt-2")}>
        <p
          aria-live="polite"
          className="text-muted-foreground mb-2 px-1 text-sm leading-6 empty:hidden"
        >
          {status}
        </p>
        {error && !running ? (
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
              重试回答
            </Button>
          </div>
        ) : null}
        <Composer running={running} />
      </div>
    </ThreadPrimitive.Root>
  );
}
