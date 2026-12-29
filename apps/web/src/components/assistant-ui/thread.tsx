"use client";

import {
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAui,
  useAuiState,
} from "@assistant-ui/react";
import { MarkdownTextPrimitive } from "@assistant-ui/react-markdown";
import {
  reviewClosuresSchema,
  reviewDrawdownDaysSchema,
  reviewHabitsSchema,
  reviewPositionChartSchema,
  reviewTimelineSchema,
} from "@milo/contracts";
import { isPeriodicRequest, isPersonalMemoryRequest } from "@milo/domain";
import { ArrowUp, CornerDownRight, RefreshCw, Square } from "lucide-react";
import {
  type ChangeEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
} from "react";
import remarkGfm from "remark-gfm";
import { Button } from "@/components/ui/button";
import { localCopyTime } from "@/lib/ledger-sync";
import { cn } from "@/lib/utils";
import type { AllocationAction } from "./allocation-ui";
import type { CalendarAction } from "./calendar-ui";
import { maxQuestionLength, readDraft, writeDraft } from "./chat-session";
import type { CurveAction } from "./curve-ui";
import type { HabitsAction } from "./habits-ui";
import { HistoryDialog } from "./history-dialog";
import {
  allocationMode,
  hasThsHoldings,
  type MonthlyQuestion,
} from "./history-ui";
import type { InvestigationAction } from "./investigation-ui";
import { HoldingsSetupDialog } from "./ledger-setup";
import type { PositionAction } from "./position-ui";
import { ReviewAllocation } from "./review-allocation";
import { ReviewCalendarList } from "./review-calendars";
import { ReviewClosuresCard } from "./review-closures";
import { ReviewCurveList } from "./review-curves";
import { ReviewDrawdownDaysCard } from "./review-drawdown-days";
import { ReviewFigures } from "./review-figures";
import { ReviewHabitsCard } from "./review-habits";
import { ReviewHoldingFilings } from "./review-holding-filings";
import { InvestigationEvidence } from "./review-investigation";
import { ReviewPosition } from "./review-position";
import { ReviewTimelineCard } from "./review-timeline";
import type { TimelineAction } from "./timeline-ui";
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
function RepeatedList({
  children,
  label,
}: {
  children?: ReactNode;
  label: string;
}) {
  return (
    <details className="my-2 text-sm">
      <summary className="text-muted-foreground focus-visible:outline-ring hover:text-foreground w-fit cursor-pointer rounded-sm py-1 focus-visible:outline-2">
        {label}
      </summary>
      <ul>{children}</ul>
    </details>
  );
}
const markdownComponents = { a: SourceText, table: ChatTable };
// Only fold repeated page rows. Source notes and reconciliation warnings stay visible.
function foldedList(label: string) {
  return {
    ...markdownComponents,
    ul: ({ children }: { children?: ReactNode }) => (
      <RepeatedList label={label}>{children}</RepeatedList>
    ),
  };
}
const timelineComponents = foldedList("查看本页文字流水");
const closureComponents = foldedList("查看各次清仓的流水编号与备注");
const positionComponents = foldedList("查看本页文字仓位与最新快照说明");
const drawdownComponents = foldedList("查看逐日文字明细");
const remarkPlugins = [remarkGfm];
const disallowedElements = ["img"];

function MarkdownText({
  foldTrades,
  foldPositions,
  foldClosures,
  foldDrawdown,
}: {
  foldClosures: boolean;
  foldDrawdown: boolean;
  foldTrades: boolean;
  foldPositions: boolean;
}) {
  let components = markdownComponents;
  if (foldDrawdown) {
    components = drawdownComponents;
  } else if (foldClosures) {
    components = closureComponents;
  } else if (foldTrades) {
    components = timelineComponents;
  } else if (foldPositions) {
    components = positionComponents;
  }
  return (
    <MarkdownTextPrimitive
      className={cn(
        "min-w-0 text-base leading-7 wrap-anywhere",
        "[&_blockquote]:border-border [&_blockquote]:text-muted-foreground [&_blockquote]:my-4 [&_blockquote]:border-l-2 [&_blockquote]:pl-4",
        "[&_h1]:mt-5 [&_h1]:mb-2 [&_h1]:text-xl [&_h1]:font-semibold [&_h2]:mt-5 [&_h2]:mb-2 [&_h2]:text-lg [&_h2]:font-semibold [&_h3]:mt-3 [&_h3]:font-medium",
        "[&_pre]:bg-secondary [&_li]:my-1 [&_ol]:my-3 [&_ol]:list-decimal [&_ol]:pl-6 [&_p]:my-2 [&_pre]:my-3 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:p-3 [&_pre]:text-sm",
        "[&_ul]:my-3 [&_ul]:list-disc [&_ul]:pl-6 [&>:first-child]:mt-0 [&>:last-child]:mb-0"
      )}
      components={components}
      disallowedElements={disallowedElements}
      remarkPlugins={remarkPlugins}
      skipHtml
      smooth={false}
    />
  );
}

function useReviewCards() {
  const metadata = useAuiState((state) => state.message.metadata.custom);
  const {
    closures,
    drawdownDays,
    habits,
    timeline,
    positionChart,
    historyLabel,
  } = metadata;
  const review = typeof historyLabel === "string";
  return {
    historyLabel,
    charts: metadata.charts,
    calendars: metadata.calendars,
    curves: metadata.curves,
    holdingFilings: metadata.holdingFilings,
    allocationChart: metadata.allocationChart,
    drawdownDays:
      !review || drawdownDays === undefined
        ? undefined
        : reviewDrawdownDaysSchema.safeParse(drawdownDays).data,
    closures:
      !review || closures === undefined
        ? undefined
        : reviewClosuresSchema.safeParse(closures).data,
    habits:
      !review || habits === undefined
        ? undefined
        : reviewHabitsSchema.safeParse(habits).data,
    timeline:
      !review || timeline === undefined
        ? undefined
        : reviewTimelineSchema.safeParse(timeline).data,
    positionChart:
      !review || positionChart === undefined
        ? undefined
        : reviewPositionChartSchema.safeParse(positionChart).data,
  };
}

function activeAction<T extends { messageId: string }>(
  id: string,
  action: T | undefined
) {
  return id === action?.messageId ? action : undefined;
}
function ConversationMessage({
  user,
  investigationAction,
  habitsAction,
  positionAction,
  timelineAction,
  allocationAction,
  calendarAction,
  curveAction,
}: {
  user: boolean;
  investigationAction: InvestigationAction | undefined;
  habitsAction: HabitsAction | undefined;
  positionAction: PositionAction | undefined;
  timelineAction: TimelineAction | undefined;
  allocationAction: AllocationAction | undefined;
  calendarAction: CalendarAction | undefined;
  curveAction: CurveAction | undefined;
}) {
  const {
    historyLabel,
    charts,
    closures,
    calendars,
    curves,
    drawdownDays,
    habits,
    allocationChart,
    holdingFilings,
    positionChart,
    timeline,
  } = useReviewCards();
  return (
    <MessagePrimitive.Root
      className={user ? "flex justify-end py-3" : "pt-2 pb-6"}
      data-closures-answer={closures ? "" : undefined}
      data-drawdown-answer={drawdownDays ? "" : undefined}
      data-habits-answer={habits ? "" : undefined}
      data-investigation-answer={investigationAction?.messageId}
      data-timeline-answer={timeline ? "" : undefined}
    >
      {user ? (
        <div className="bg-accent/65 max-w-[90%] rounded-[20px] rounded-br-md px-4 py-2.5 text-base leading-7 wrap-anywhere whitespace-pre-wrap">
          <span className="sr-only">你：</span>
          <MessagePrimitive.Parts />
        </div>
      ) : (
        <>
          <p className="mb-1 flex flex-wrap items-baseline gap-x-3 font-serif text-xl font-semibold tracking-tight">
            Milo
            {typeof historyLabel === "string" && (
              <span className="text-success font-sans text-xs font-medium tracking-normal tabular-nums">
                本机复盘 · {historyLabel}
              </span>
            )}
          </p>
          {positionChart !== undefined && (
            <ReviewPosition ask={positionAction?.ask} chart={positionChart} />
          )}
          {holdingFilings === undefined ? (
            <MessagePrimitive.Parts>
              {({ part }) =>
                part.type === "text" ? (
                  <MarkdownText
                    foldClosures={Boolean(closures)}
                    foldDrawdown={Boolean(drawdownDays)}
                    foldPositions={positionChart?.kind === "list"}
                    foldTrades={Boolean(timeline && !timeline.selected)}
                  />
                ) : null
              }
            </MessagePrimitive.Parts>
          ) : (
            <div className="leading-7 wrap-anywhere whitespace-pre-wrap">
              <MessagePrimitive.Parts />
            </div>
          )}
          {typeof historyLabel === "string" && charts !== undefined && (
            <ReviewFigures charts={charts} />
          )}
          {typeof historyLabel === "string" && calendars !== undefined && (
            <ReviewCalendarList
              ask={calendarAction?.ask}
              calendars={calendars}
            />
          )}
          {typeof historyLabel === "string" && curves !== undefined && (
            <ReviewCurveList ask={curveAction?.ask} curves={curves} />
          )}
          {drawdownDays !== undefined && (
            <ReviewDrawdownDaysCard
              ask={curveAction?.ask}
              report={drawdownDays}
            />
          )}
          {closures !== undefined && (
            <ReviewClosuresCard ask={timelineAction?.ask} report={closures} />
          )}
          {timeline !== undefined && (
            <ReviewTimelineCard action={timelineAction} timeline={timeline} />
          )}
          {curveAction?.returnToDays !== undefined && (
            <Button
              className="mt-3 h-11"
              onClick={curveAction.returnToDays}
              type="button"
              variant="secondary"
            >
              返回回撤明细
            </Button>
          )}
          {habits !== undefined && (
            <ReviewHabitsCard ask={habitsAction?.ask} report={habits} />
          )}
          <InvestigationEvidence action={investigationAction} />
          {typeof historyLabel === "string" &&
            allocationChart !== undefined && (
              <ReviewAllocation
                ask={allocationAction?.ask}
                chart={allocationChart}
              />
            )}
          {typeof historyLabel === "string" && holdingFilings !== undefined && (
            <ReviewHoldingFilings
              ask={allocationAction?.ask}
              canOpenArchive={allocationAction?.canOpenArchive === true}
              report={holdingFilings}
            />
          )}
        </>
      )}
    </MessagePrimitive.Root>
  );
}

interface Controls {
  clearPrompt: () => void;
  ledger: LedgerConnection;
  local: boolean;
  model: ReactNode;
  modelConfigured: boolean;
  month: string | null;
  onMemory: () => void;
  onPeriodic: () => void;
  onSelectMonth: (month: string | null, report?: MonthlyQuestion) => void;
  resumeMonth: string | null;
  syncPrompt: string | null;
}

function SyncButton({
  ledger,
  local,
  running,
}: Pick<Controls, "ledger" | "local"> & { running: boolean }) {
  const { snapshot, pending, refresh, needsRead, reading } = ledger;
  if (!hasThsHoldings(snapshot)) {
    return (
      <HoldingsSetupDialog
        disabled={running || pending}
        ledger={ledger}
        local={local}
      />
    );
  }
  if (!(needsRead || snapshot.authorized) && local && !running && !pending) {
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
  if (needsRead || !snapshot.authorized || reading) {
    return (
      <Button
        className="text-muted-foreground h-11 px-2 text-[13px]"
        disabled={running || pending}
        onClick={refresh}
        type="button"
        variant="link"
      >
        {reading ? "读取中…" : "重新读取"}
      </Button>
    );
  }
  const label = `同步同花顺持仓，上次同步于${localCopyTime(snapshot.importedAt)}`;
  return (
    <Button
      aria-label={label}
      className="text-muted-foreground h-11 min-w-11 gap-1.5 rounded-full text-[13px] font-normal has-[>svg]:px-2"
      disabled={running || pending}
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
          <span className="max-[360px]:sr-only">
            {snapshot.holdingCount} 项持仓
          </span>
        </>
      )}
      <RefreshCw
        aria-hidden
        className={cn("size-3.5", pending && "motion-safe:animate-spin")}
      />
    </Button>
  );
}

function composerLabels(month: string | null, hasHoldings: boolean) {
  if (month === allocationMode) {
    return {
      label: "本机持仓分布问题",
      prompt: "输入 H1 看明细，也可以问「试算 H1 调至 10%」或「持仓财报」",
    };
  }
  return month
    ? {
        label: `${month} 本机复盘问题`,
        prompt: hasHoldings
          ? "这周和上周比，哪些股票由盈转亏？"
          : "问「账户盈亏」「交易流水」或「盈亏日历」",
      }
    : { label: "持仓问题", prompt: "想了解持仓的哪些情况？" };
}

function Composer({
  running,
  ready,
  id,
  local,
  ledger,
  model,
  modelConfigured,
  month,
  onMemory,
  onPeriodic,
  clearPrompt,
  resumeMonth,
  syncPrompt,
  onSelectMonth,
}: Controls & {
  running: boolean;
  ready: boolean;
  id: string;
}) {
  const aui = useAui();
  const input = useRef<HTMLTextAreaElement>(null);
  const loaded = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (loaded.current !== id) {
      loaded.current = id;
      // Replace even when the new draft is empty. The composer is shared.
      aui.composer.setText(readDraft(id));
    }
  }, [aui, id]);
  const saveDraft = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) => {
      const text = event.target.value;
      writeDraft(
        isPersonalMemoryRequest(text) || isPeriodicRequest(text) ? "" : text,
        id
      );
    },
    [id]
  );
  const refocus = useCallback(
    () => requestAnimationFrame(() => input.current?.focus()),
    []
  );
  const switchMode = useCallback(
    (value: string | null, report?: MonthlyQuestion) => {
      onSelectMonth(value, report);
      if (!report) {
        refocus();
      }
    },
    [onSelectMonth, refocus]
  );
  const holdings = useCallback(() => switchMode(null), [switchMode]);
  const resume = useCallback(() => {
    if (resumeMonth) {
      switchMode(resumeMonth);
    }
  }, [resumeMonth, switchMode]);
  const disabled = !ready || running || ledger.pending;
  const hasHoldings = hasThsHoldings(ledger.snapshot);
  const { prompt, label } = composerLabels(month, hasHoldings);
  return (
    <ComposerPrimitive.Root className="milo-composer bg-sheet min-w-0 rounded-[22px] border p-3 transition-shadow sm:p-4">
      {resumeMonth !== null && (
        <Button
          className="text-success mb-1 min-h-11 gap-1.5 px-2 text-sm"
          disabled={disabled}
          onClick={resume}
          type="button"
          variant="ghost"
        >
          <CornerDownRight aria-hidden />
          继续 {resumeMonth} 本机复盘
        </Button>
      )}
      <ComposerPrimitive.Input
        addAttachmentOnPaste={false}
        aria-label={label}
        className={cn(
          "placeholder:text-muted-foreground block max-h-[min(30dvh,12rem)] min-h-14 w-full resize-none bg-transparent px-2 py-1.5 text-base leading-7 outline-none sm:text-[17px]",
          month && "min-h-[4.25rem] sm:min-h-14"
        )}
        maxLength={maxQuestionLength}
        onChange={saveDraft}
        placeholder={ready ? prompt : "正在读取对话…"}
        ref={input}
        rows={1}
        submitMode="enter"
        unstable_insertNewlineOnTouchEnter
      />
      <div className="flex items-center gap-1 sm:gap-2">
        {!month && model}
        <HistoryDialog
          clearPrompt={clearPrompt}
          disabled={disabled}
          hasHoldings={hasHoldings}
          local={local}
          month={month}
          onEnter={switchMode}
          onMemory={onMemory}
          onPeriodic={onPeriodic}
          syncPrompt={syncPrompt}
        />
        <div className="flex-1" />
        {month && modelConfigured && hasHoldings ? (
          <Button
            aria-label="切回 DeepSeek 持仓问答"
            className="text-muted-foreground h-11 px-2 text-[13px]"
            disabled={disabled}
            onClick={holdings}
            type="button"
            variant="link"
          >
            {month === allocationMode ? (
              "切回 DeepSeek"
            ) : (
              <>
                切回<span className="hidden sm:inline">DeepSeek</span>持仓
              </>
            )}
          </Button>
        ) : (
          <SyncButton ledger={ledger} local={local} running={running} />
        )}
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
  allocationAction: AllocationAction | undefined;
  calendarAction: CalendarAction | undefined;
  curveAction: CurveAction | undefined;
  error: string;
  habitsAction: HabitsAction | undefined;
  id: string;
  investigationAction: InvestigationAction | undefined;
  notice: string;
  onOlder: (() => Promise<void>) | undefined;
  onRetry: () => Promise<void>;
  paging: boolean;
  periodicButton: ReactNode;
  positionAction: PositionAction | undefined;
  ready: boolean;
  recoveredDraft: { question: string } | null;
  retryLabel: string;
  timelineAction: TimelineAction | undefined;
}
export function MiloThread({
  investigationAction,
  habitsAction,
  positionAction,
  timelineAction,
  allocationAction,
  calendarAction,
  curveAction,
  ledger,
  local,
  model,
  modelConfigured,
  month,
  onMemory,
  onPeriodic,
  clearPrompt,
  resumeMonth,
  syncPrompt,
  periodicButton,
  onSelectMonth,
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
  const hasHoldings = hasThsHoldings(ledger.snapshot);
  const showLedger = !(month && modelConfigured && hasHoldings);
  const aui = useAui();
  const showAllocation = useCallback(
    () => onSelectMonth(allocationMode),
    [onSelectMonth]
  );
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
                <ConversationMessage
                  allocationAction={activeAction(message.id, allocationAction)}
                  calendarAction={activeAction(message.id, calendarAction)}
                  curveAction={activeAction(message.id, curveAction)}
                  habitsAction={activeAction(message.id, habitsAction)}
                  investigationAction={activeAction(
                    message.id,
                    investigationAction
                  )}
                  positionAction={activeAction(message.id, positionAction)}
                  timelineAction={activeAction(message.id, timelineAction)}
                  user={message.role === "user"}
                />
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
        {empty && month === allocationMode && hasHoldings && (
          <div className="mb-4 flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
            <Button
              className="bg-sheet min-h-11 rounded-full"
              disabled={!ready || running || ledger.pending}
              onClick={showAllocation}
              type="button"
              variant="outline"
            >
              查看持仓分布
            </Button>
            <span className="text-muted-foreground text-[13px]">
              点「本机复盘」选择月份或查看投资原则
            </span>
          </div>
        )}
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
              {ledger.error}
            </p>
          )}
          {showLedger &&
            hasHoldings &&
            !ledger.pending &&
            !ledger.error &&
            ledger.snapshot?.holdingCount === 0 && (
              <p className="mb-2 px-2" role="status">
                当前没有持仓。可选择「本机复盘」查看历史交易。
              </p>
            )}
        </div>
        <Composer
          clearPrompt={clearPrompt}
          id={id}
          ledger={ledger}
          local={local}
          model={model}
          modelConfigured={modelConfigured}
          month={month}
          onMemory={onMemory}
          onPeriodic={onPeriodic}
          onSelectMonth={onSelectMonth}
          ready={ready}
          resumeMonth={resumeMonth}
          running={running}
          syncPrompt={syncPrompt}
        />
        <div className="mt-1 flex flex-wrap items-center gap-x-2 pl-2">
          {month ? (
            <p
              className="text-success mr-auto text-[13px] leading-5 text-pretty"
              role="status"
            >
              复盘仅在本机处理，不会发给 DeepSeek。
            </p>
          ) : (
            <p
              className="text-muted-foreground mr-auto text-[13px] leading-5 text-pretty"
              role="status"
            >
              DeepSeek 会收到你的问题、相关持仓和近期持仓对话。
            </p>
          )}
          {!(modelConfigured && hasHoldings) && model}
          {periodicButton}
        </div>
      </div>
    </ThreadPrimitive.Root>
  );
}
