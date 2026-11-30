"use client";

import {
  ComposerPrimitive,
  ErrorPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  type ToolCallMessagePartProps,
  useAui,
  useAuiState,
} from "@assistant-ui/react";
import { MarkdownTextPrimitive } from "@assistant-ui/react-markdown";
import { matchQuestionIssuer } from "@milo/domain";
import {
  ArrowDown,
  ArrowUpRight,
  ChevronDown,
  CircleAlert,
} from "lucide-react";
import {
  type FormEvent,
  type MouseEvent,
  useCallback,
  useId,
  useRef,
  useState,
} from "react";
import { InvestmentProfile } from "@/components/investment-profile";
import type { OpenIssuerThesis } from "@/components/issuer-picker";
import { LedgerHoldings } from "@/components/ledger-holdings";
import type { StartMandate } from "@/components/mandate-form";
import {
  MandateWorkspace,
  type MandateWorkspaceHandle,
} from "@/components/mandate-workspace";
import {
  ThesisWorkspace,
  type ThesisWorkspaceHandle,
} from "@/components/thesis-workspace";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// Composed from the official primitives; runtime and persistence stay outside this UI.
// https://www.assistant-ui.com/docs/primitives/thread
// https://www.assistant-ui.com/docs/primitives/composer

const suggestedQuestions = [
  "中芯国际这季的营收、净利润和经营现金流，和上季比怎么变了？",
  "台积电最近一份财报中，库存同比增加了吗？",
] as const;

function preventSubmission(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
}

function MarkdownText() {
  return (
    <MarkdownTextPrimitive
      className={cn(
        "min-w-0 text-sm leading-7 wrap-anywhere sm:text-base",
        "[&_a:focus-visible]:outline-ring [&_a]:underline [&_a]:underline-offset-4 [&_a:focus-visible]:outline-2",
        "[&_blockquote]:border-border [&_blockquote]:text-muted-foreground [&_blockquote]:my-4 [&_blockquote]:border-l-2 [&_blockquote]:pl-4",
        "[&_h1]:mt-6 [&_h1]:mb-3 [&_h1]:text-xl [&_h1]:font-medium [&_h2]:mt-6 [&_h2]:mb-3 [&_h2]:text-lg [&_h2]:font-medium",
        "[&_h3]:mt-5 [&_h3]:mb-2 [&_h3]:font-medium [&_li]:my-1 [&_ol]:my-3 [&_ol]:list-decimal [&_ol]:pl-6",
        "[&_pre]:bg-secondary [&_p]:my-3 [&_pre]:my-4 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:p-4 [&_pre]:text-xs",
        "[&_ul]:my-3 [&_ul]:list-disc [&_ul]:pl-6 [&>:first-child]:mt-0 [&>:last-child]:mb-0"
      )}
      skipHtml
      smooth={false}
    />
  );
}

function ToolFallback({
  isError,
  result,
  status,
  toolName,
}: ToolCallMessagePartProps<Record<string, unknown>, unknown>) {
  let statusLabel = "处理中";
  if (status.type === "complete") {
    statusLabel = result === undefined ? "已结束，未返回结果" : "已返回结果";
  } else if (status.type === "requires-action") {
    statusLabel = "等待确认";
  } else if (status.type === "incomplete") {
    statusLabel = "未完成";
  }
  if (isError) {
    statusLabel = "处理失败";
  }

  return (
    <details className="bg-secondary/50 my-3 rounded-lg border text-sm">
      <summary className="focus-visible:outline-ring min-h-11 cursor-pointer rounded-lg px-4 py-3 focus-visible:outline-2 focus-visible:outline-offset-2">
        查询步骤 · {statusLabel}
      </summary>
      <div className="text-muted-foreground border-t px-4 py-3">
        <p className="font-mono text-xs wrap-anywhere">{toolName}</p>
        <p className="mt-2 leading-6">
          {isError
            ? "这一步暂未取得可用结果。"
            : "此处展示调用状态，具体资料与结论以回复中的说明为准。"}
        </p>
      </div>
    </details>
  );
}

function UserMessage() {
  return (
    <MessagePrimitive.Root className="flex justify-end py-4">
      <div className="bg-secondary max-w-[90%] rounded-2xl px-5 py-3 text-sm leading-7 sm:max-w-[85%] sm:text-base">
        <span className="sr-only">你：</span>
        <MessagePrimitive.Parts />
      </div>
    </MessagePrimitive.Root>
  );
}

function AssistantMessage() {
  return (
    <MessagePrimitive.Root className="min-w-0 py-5">
      <p className="text-muted-foreground mb-3 font-mono text-xs tracking-wider">
        MILO
      </p>
      <MessagePrimitive.Parts>
        {({ part }) => {
          if (part.type === "text") {
            return <MarkdownText />;
          }
          if (part.type === "tool-call") {
            return part.toolUI ?? <ToolFallback {...part} />;
          }
          return null;
        }}
      </MessagePrimitive.Parts>
      <MessagePrimitive.Error>
        <ErrorPrimitive.Root className="border-destructive/30 bg-destructive/5 text-destructive mt-4 flex items-start gap-2 rounded-lg border p-3 text-sm">
          <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <ErrorPrimitive.Message>
            暂时未能完成这次回复，请稍后重试。
          </ErrorPrimitive.Message>
        </ErrorPrimitive.Root>
      </MessagePrimitive.Error>
    </MessagePrimitive.Root>
  );
}

function QuestionComposer({
  compact,
  onTrack,
}: {
  compact: boolean;
  onTrack: StartMandate;
}) {
  const aui = useAui();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const inputId = useId();
  const descriptionId = useId();
  const suggestionsId = useId();
  const [showSuggestions, setShowSuggestions] = useState(false);
  const text = useAuiState((state) => state.composer.text);
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const show = expanded ?? (!compact || text.length > 0);
  const tooLong = text.length > 2000;
  const open = useCallback(() => {
    setExpanded(true);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, []);
  const collapse = useCallback(() => {
    setExpanded(false);
    requestAnimationFrame(() => toggleRef.current?.focus());
  }, []);
  const handOff = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      const question = aui.composer.getState().text;
      if (!question.trim() || question.length > 2000) {
        return;
      }
      onTrack(
        {
          origin: "question-draft",
          issuer: matchQuestionIssuer(question),
          question,
          onCreated: () => {
            if (aui.composer.getState().text === question) {
              aui.composer.setText("");
              setExpanded(null);
              setShowSuggestions(false);
            }
          },
        },
        event.currentTarget
      );
    },
    [aui, onTrack]
  );
  const toggleSuggestions = useCallback(
    () => setShowSuggestions((shown) => !shown),
    []
  );

  const prepareQuestion = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      aui.composer.setText(event.currentTarget.value);
      setShowSuggestions(false);
      inputRef.current?.focus();
    },
    [aui]
  );

  if (!show) {
    return (
      <Button
        aria-expanded={false}
        className="my-2 min-h-11 px-2"
        onClick={open}
        ref={toggleRef}
        type="button"
        variant="ghost"
      >
        {text.length ? "继续编辑问题草稿" : "写下投资问题"}
        <ArrowUpRight aria-hidden="true" className="size-4" />
      </Button>
    );
  }

  return (
    <ComposerPrimitive.Root
      className="border-input bg-background focus-within:border-ring mt-3 rounded-xl border p-3 transition-colors sm:p-4"
      onSubmit={preventSubmission}
    >
      <label className="block px-2 text-sm font-medium" htmlFor={inputId}>
        你想从下一份财报核对什么？
      </label>
      <ComposerPrimitive.Input
        addAttachmentOnPaste={false}
        aria-describedby={descriptionId}
        aria-invalid={tooLong}
        className="placeholder:text-muted-foreground block max-h-48 min-h-20 w-full resize-none bg-transparent px-2 py-2 text-base leading-7 outline-none"
        id={inputId}
        placeholder="例如：中芯国际这季的毛利率和上季相比怎么样？"
        ref={inputRef}
        rows={2}
        submitMode="none"
      />
      <p
        className="text-muted-foreground px-2 text-xs leading-5"
        id={descriptionId}
      >
        {tooLong
          ? "问题超过 2000 个字符，请缩短后继续。"
          : "草稿仅在本页保留。下一步确认公司和检查频率。"}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button
          className="min-h-11"
          disabled={!text.trim() || tooLong}
          onClick={handOff}
          type="button"
        >
          用这个问题新建委托
        </Button>
        {text.length === 0 && (
          <Button
            aria-controls={suggestionsId}
            aria-expanded={showSuggestions}
            className="text-muted-foreground min-h-11 px-2 font-normal"
            onClick={toggleSuggestions}
            type="button"
            variant="ghost"
          >
            示例问题
            <ChevronDown
              aria-hidden="true"
              className={cn("size-4", showSuggestions && "rotate-180")}
            />
          </Button>
        )}
        {compact ? (
          <Button
            aria-expanded={true}
            className="text-muted-foreground ml-auto min-h-11 px-2"
            onClick={collapse}
            type="button"
            variant="ghost"
          >
            收起草稿
          </Button>
        ) : null}
      </div>
      <div
        className="mt-3 border-t pt-2"
        hidden={!showSuggestions || text.length > 0}
        id={suggestionsId}
      >
        {suggestedQuestions.map((question) => (
          <Button
            className="text-muted-foreground h-auto min-h-11 w-full justify-between gap-4 px-2 text-left font-normal whitespace-normal"
            key={question}
            onClick={prepareQuestion}
            type="button"
            value={question}
            variant="ghost"
          >
            {question}
            <ArrowUpRight aria-hidden="true" className="size-4" />
          </Button>
        ))}
      </div>
    </ComposerPrimitive.Root>
  );
}

export function MiloThread() {
  const isEmpty = useAuiState((state) => state.thread.isEmpty);
  const mandates = useRef<MandateWorkspaceHandle | null>(null);
  const theses = useRef<ThesisWorkspaceHandle | null>(null);
  const openThesis = useCallback<OpenIssuerThesis>((issuer, button) => {
    theses.current?.open(issuer, button);
  }, []);
  const startMandate = useCallback<StartMandate>((context, button) => {
    mandates.current?.start(context, button);
  }, []);

  const renderComposer = useCallback(
    (compact: boolean) => (
      <QuestionComposer compact={compact} onTrack={startMandate} />
    ),
    [startMandate]
  );

  return (
    <ThreadPrimitive.Root className="flex min-h-0 flex-1 flex-col">
      <ThreadPrimitive.Viewport
        autoScroll={!isEmpty}
        className="min-h-0 flex-1 overflow-y-auto"
        scrollToBottomOnInitialize={false}
      >
        <div className="milo-workspace mx-auto w-full max-w-3xl">
          <header className="border-border mb-7 flex items-center gap-3 border-b pb-5 sm:mb-10">
            <span
              aria-hidden="true"
              className="border-foreground grid size-9 shrink-0 place-items-center rounded-lg border text-xl leading-none font-medium tracking-tight"
            >
              m.
            </span>
            <span className="text-xl font-medium tracking-tight">Milo</span>
            <span className="text-muted-foreground ml-auto text-sm">
              个人投资 Agent
            </span>
          </header>
          <MandateWorkspace
            onThesis={openThesis}
            ref={mandates}
            renderComposer={renderComposer}
          />
          <ThesisWorkspace onTrack={startMandate} ref={theses} />
          <InvestmentProfile />
          <section
            aria-label="投资记账本"
            className="border-border mt-8 border-t pt-6 sm:mt-10"
          >
            <h2 className="mb-3 text-xl font-medium tracking-tight">
              我的持仓
            </h2>
            <LedgerHoldings onThesis={openThesis} onTrack={startMandate} />
          </section>
          {!isEmpty && (
            <section
              aria-label="对话记录"
              className="border-border mt-8 border-t pt-6 sm:mt-10"
            >
              <h2 className="mb-3 text-xl font-medium tracking-tight">
                对话记录
              </h2>
              <ThreadPrimitive.Messages>
                {({ message }) => {
                  if (message.role === "user") {
                    return <UserMessage />;
                  }
                  if (message.role === "assistant") {
                    return <AssistantMessage />;
                  }
                  return null;
                }}
              </ThreadPrimitive.Messages>
              <div className="flex justify-center py-3">
                <ThreadPrimitive.ScrollToBottom asChild>
                  <Button className="min-h-11" type="button" variant="outline">
                    <ArrowDown aria-hidden="true" className="size-4" />
                    回到最新消息
                  </Button>
                </ThreadPrimitive.ScrollToBottom>
              </div>
            </section>
          )}
        </div>
      </ThreadPrimitive.Viewport>
    </ThreadPrimitive.Root>
  );
}
