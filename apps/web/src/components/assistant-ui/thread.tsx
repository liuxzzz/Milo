"use client";

import {
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAui,
  useAuiState,
} from "@assistant-ui/react";
import { MarkdownTextPrimitive } from "@assistant-ui/react-markdown";
import { ArrowUp, RefreshCw, Square } from "lucide-react";
import {
  type ChangeEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
} from "react";
import remarkGfm from "remark-gfm";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { maxQuestionLength, readDraft, writeDraft } from "./chat-session";
import type { LedgerConnection } from "./use-ledger";

function SourceText({ children }: { children?: ReactNode }) {
  return children;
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
const markdownComponents = { a: SourceText, table: ChatTable };
const remarkPlugins = [remarkGfm];
const disallowedElements = ["img"];

function MarkdownText() {
  return (
    <MarkdownTextPrimitive
      className={cn(
        "min-w-0 text-base leading-7 wrap-anywhere",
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
    <MessagePrimitive.Root
      className={user ? "flex justify-end py-3" : "pt-2 pb-6"}
    >
      {user ? (
        <div className="bg-accent/65 max-w-[90%] rounded-[20px] rounded-br-md px-4 py-2.5 text-base leading-7 wrap-anywhere whitespace-pre-wrap">
          <span className="sr-only">你：</span>
          <MessagePrimitive.Parts />
        </div>
      ) : (
        <>
          <p className="mb-1 font-serif text-xl font-semibold tracking-tight">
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

interface Controls {
  ledger: LedgerConnection;
  local: boolean;
  model: ReactNode;
}

function SyncButton({
  ledger,
  local,
  running,
}: Omit<Controls, "model"> & { running: boolean }) {
  const { snapshot, pending, refresh } = ledger;
  if (!snapshot?.importedAt) {
    return null;
  }
  if (!snapshot.authorized && local && !running) {
    return (
      <Button
        asChild
        className="text-muted-foreground h-11 px-2 text-[13px]"
        variant="link"
      >
        <a href="/api/ledger/connect">重新连接</a>
      </Button>
    );
  }
  const time = new Date(snapshot.importedAt).toLocaleString("zh-CN", {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const label = `同步同花顺持仓，上次同步于${time}`;
  return (
    <Button
      aria-label={label}
      className="text-muted-foreground h-11 gap-1.5 rounded-full text-[13px] font-normal has-[>svg]:px-2"
      disabled={running || pending || !snapshot.authorized}
      onClick={refresh}
      title={label}
      type="button"
      variant="ghost"
    >
      {pending ? (
        "同步中…"
      ) : (
        <>
          <span className="hidden sm:inline">同花顺 · </span>
          {snapshot.holdingCount} 项持仓
        </>
      )}
      <RefreshCw
        aria-hidden
        className={cn("size-3.5", pending && "motion-safe:animate-spin")}
      />
    </Button>
  );
}

function Composer({
  running,
  ready,
  id,
  local,
  ledger,
  model,
}: Controls & {
  running: boolean;
  ready: boolean;
  id: string;
}) {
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
    <ComposerPrimitive.Root className="milo-composer bg-sheet min-w-0 rounded-[22px] border p-3 transition-shadow sm:p-4">
      <ComposerPrimitive.Input
        addAttachmentOnPaste={false}
        aria-label="持仓问题"
        className="placeholder:text-muted-foreground block max-h-[min(30dvh,12rem)] min-h-14 w-full resize-none bg-transparent px-2 py-1.5 text-base leading-7 outline-none sm:text-[17px]"
        maxLength={maxQuestionLength}
        onChange={saveDraft}
        placeholder={ready ? "想了解持仓的哪些情况？" : "正在读取对话…"}
        ref={input}
        rows={1}
        submitMode="enter"
        unstable_insertNewlineOnTouchEnter
      />
      <div className="flex items-center gap-1 sm:gap-2">
        {model}
        <div className="flex-1" />
        <SyncButton ledger={ledger} local={local} running={running} />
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
      </div>
    </ComposerPrimitive.Root>
  );
}

interface ThreadProps extends Controls {
  error: string;
  id: string;
  notice: string;
  onOlder: (() => Promise<void>) | undefined;
  onRetry: () => Promise<void>;
  paging: boolean;
  ready: boolean;
  recoveredDraft: { question: string } | null;
  retryLabel: string;
}
export function MiloThread({
  ledger,
  local,
  model,
  id,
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
    <ThreadPrimitive.Root className="flex h-full min-w-0 flex-col">
      <ThreadPrimitive.Viewport
        aria-label="对话记录"
        className={cn(
          "min-h-0 flex-1 overflow-y-auto overscroll-contain px-5",
          empty && "hidden"
        )}
        scrollToBottomOnInitialize
      >
        <div className="mx-auto max-w-2xl pt-[max(1.25rem,env(safe-area-inset-top))] pb-3">
          {onOlder ? (
            <Button
              className="text-muted-foreground mx-auto flex h-11"
              disabled={paging}
              onClick={onOlder}
              type="button"
              variant="link"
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
      <div
        className={cn(
          "mx-auto flex w-full max-w-[44.5rem] shrink-0 flex-col px-5",
          empty
            ? "my-auto pt-10 pb-[max(2.5rem,12dvh)]"
            : "pt-2 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:pb-8"
        )}
      >
        {empty && <h1 className="milo-signature mb-9 text-center">Milo</h1>}
        <div className="text-muted-foreground text-sm leading-6">
          <p aria-live="polite" className="mb-2 px-2 empty:hidden">
            {status}
          </p>
          {error && !running && (
            <div className="mb-2 flex flex-wrap items-center gap-x-3 px-2">
              <p role="status">{error}</p>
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
          {ledger.error.length > 0 && (
            <p className="mb-2 px-2" role="status">
              {ledger.error} 仍可询问上次同步的持仓。
            </p>
          )}
        </div>
        <Composer
          id={id}
          ledger={ledger}
          local={local}
          model={model}
          ready={ready}
          running={running}
        />
        {empty && (
          <p className="text-muted-foreground mt-4 text-center text-[13px] leading-5 text-balance">
            持仓存于本机。提问时，DeepSeek 会收到相关持仓和近期对话。
          </p>
        )}
      </div>
    </ThreadPrimitive.Root>
  );
}
