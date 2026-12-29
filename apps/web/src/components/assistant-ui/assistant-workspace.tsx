"use client";

import {
  type AppendMessage,
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
} from "@assistant-ui/react";
import {
  type AllocationChart,
  type ConversationTurn,
  conversationPageSchema,
  conversationReplySchema,
  type HoldingFilings,
  type ReviewCalendars,
  type ReviewCharts,
  type ReviewClosures,
  type ReviewCurves,
  type ReviewDrawdownDays,
  type ReviewHabits,
  type ReviewPositionChart,
  type ReviewTimeline,
} from "@milo/contracts";
import {
  isAllocationScenarioRequest,
  isPeriodicRequest,
  isPersonalMemoryRequest,
} from "@milo/domain";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { allocationAction, latestAllocation } from "./allocation-ui";
import { calendarTarget } from "./calendar-ui";
import { readDraft, writeDraft } from "./chat-session";
import {
  addConversation,
  ConversationApiError,
  conversationApi,
  errorText,
} from "./conversation-api";
import { bindCurveAction } from "./curve-ui";
import { habitsTarget } from "./habits-ui";
import {
  allocationMode,
  blocksPeriodicReview,
  canUseMode,
  chatScope,
  draftKey,
  historyLabel,
  workspaceId as id,
  type MonthlyQuestion,
  periodicRequest,
  resumeReviewMonth,
  sameScope,
  saveSelectedMonth,
  startMonthlyReport,
  turnMode,
  validMonth,
} from "./history-ui";
import { bindInvestigation } from "./investigation-ui";
import { MemoryDialog } from "./memory-dialog";
import { PeriodicDialog } from "./periodic-dialog";
import { PeriodicButton, usePeriodicInbox } from "./periodic-inbox";
import { parseMemoryEdit } from "./personal-memory";
import { positionTarget } from "./position-ui";
import { bindReviewAction, type ReviewRequest } from "./review-action";
import { MiloThread } from "./thread";
import { timelineAction, timelineTitles } from "./timeline-ui";
import type { LedgerConnection } from "./use-ledger";

interface DisplayMessage {
  content: string;
  id: string;
  metadata?: {
    custom: {
      historyLabel: string;
      allocationChart?: AllocationChart;
      holdingFilings?: HoldingFilings;
      charts?: ReviewCharts;
      closures?: ReviewClosures;
      calendars?: ReviewCalendars;
      curves?: ReviewCurves;
      drawdownDays?: ReviewDrawdownDays;
      habits?: ReviewHabits;
      positionChart?: ReviewPositionChart;
      timeline?: ReviewTimeline;
    };
  };
  role: "user" | "assistant";
}
const convertMessage = (message: DisplayMessage) => message;

function displayMessages(turns: ConversationTurn[]) {
  return turns.flatMap<DisplayMessage>((turn) => {
    const result: DisplayMessage[] = [];
    const mode = turnMode(turn);
    if (mode === undefined) {
      return result;
    }
    result.push({ id: turn.id, role: "user", content: turn.question });
    if (turn.answer) {
      result.push({
        id: `${turn.id}-answer`,
        role: "assistant",
        content: turn.answer,
        ...(mode !== null && {
          metadata: {
            custom: {
              historyLabel: turn.timeline
                ? timelineTitles[turn.timeline.kind]
                : historyLabel(mode, turn.review),
              ...(turn.allocationChart && {
                allocationChart: turn.allocationChart,
              }),
              ...(turn.holdingFilings && {
                holdingFilings: turn.holdingFilings,
              }),
              ...(turn.charts?.length && { charts: turn.charts }),
              ...(turn.closures && { closures: turn.closures }),
              ...(turn.calendars?.length && { calendars: turn.calendars }),
              ...(turn.curves?.length && { curves: turn.curves }),
              ...(turn.drawdownDays && { drawdownDays: turn.drawdownDays }),
              ...(turn.habits && { habits: turn.habits }),
              ...(turn.positionChart && { positionChart: turn.positionChart }),
              ...(turn.timeline && { timeline: turn.timeline }),
            },
          },
        }),
      });
    }
    return result;
  });
}

const path = `/${id}`;

export function AssistantWorkspace({
  ledger,
  model,
  local,
  initialMode,
  initialReview,
  modelConfigured,
}: {
  ledger: LedgerConnection;
  model: ReactNode;
  local: boolean;
  initialMode: string | null;
  initialReview: ReviewRequest | null;
  modelConfigured: boolean;
}) {
  const [turns, setTurns] = useState<ConversationTurn[]>([]);
  const inbox = usePeriodicInbox();
  const [periodic, setPeriodic] = useState<string | null>(null);
  const openPeriodic = useCallback(() => setPeriodic(""), []);
  const closePeriodic = useCallback(() => setPeriodic(null), []);
  const [syncPrompt, setSyncPrompt] = useState<string | null>(null);
  const clearPrompt = useCallback(() => setSyncPrompt(null), []);
  const [memory, setMemory] = useState<string | null>(null);
  const openMemory = useCallback(() => setMemory(""), []);
  const closeMemory = useCallback(() => setMemory(null), []);
  const [before, setBefore] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const canSelect = useCallback(
    (mode: string | null) => canUseMode(mode, modelConfigured, ledger.snapshot),
    [ledger.snapshot, modelConfigured]
  );
  const [month, setMonth] = useState(initialMode);
  useEffect(() => {
    saveSelectedMonth(id, month);
  }, [month]);
  const draftId = draftKey(id, month);
  const [recoveredDraft, setRecoveredDraft] = useState<{
    id: string;
    question: string;
  } | null>(null);
  const [running, setRunning] = useState(false);
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [paging, setPaging] = useState(false);
  const active = useRef<AbortController | null>(null);
  const figureTurn = useRef<string | null>(null);
  const alive = useRef<boolean>(false);
  const initialized = useRef<boolean>(false);
  const version = useRef(0);
  const load = useCallback(async () => {
    version.current += 1;
    const revision = version.current;
    if (!initialized.current) {
      await addConversation(id);
      initialized.current = true;
    }
    const page = conversationPageSchema.parse(await conversationApi(path));
    if (!alive.current || revision !== version.current) {
      return;
    }
    setTurns(page.turns);
    setBefore(page.before);
    setRemoteBusy(
      Boolean(page.busyUntil && Date.parse(page.busyUntil) > Date.now())
    );
    setReady(true);
    setError("");
  }, []);
  const reload = useCallback(async () => {
    try {
      await load();
    } catch (cause) {
      if (alive.current) {
        setError(errorText(cause));
      }
    }
  }, [load]);
  useEffect(() => {
    alive.current = true;
    void reload();
    return () => {
      alive.current = false;
      version.current += 1;
    };
  }, [reload]);

  useEffect(() => {
    if (!remoteBusy) {
      return;
    }
    const timer = window.setInterval(reload, 1500);
    return () => window.clearInterval(timer);
  }, [remoteBusy, reload]);

  const recoverConflict = useCallback(
    async (turn: ConversationTurn) => {
      await reload();
      // A figure action never consumed the composer's draft. Also keep
      // any new text typed while waiting for a different request.
      if (figureTurn.current !== turn.id && !readDraft(draftId)) {
        writeDraft(turn.question, draftId);
        setRecoveredDraft({ id: draftId, question: turn.question });
      }
    },
    [draftId, reload]
  );
  const run = useCallback(
    async (
      turn: ConversationTurn,
      after: string | null,
      destination = month
    ) => {
      if (
        active.current ||
        !ready ||
        remoteBusy ||
        !canSelect(destination) ||
        !sameScope(turn, destination)
      ) {
        return;
      }
      const controller = new AbortController();
      active.current = controller;
      version.current += 1;
      setRunning(true);
      setRecoveredDraft(null);
      setError("");
      setNotice("");
      try {
        const data = conversationReplySchema.parse(
          await conversationApi(
            `${path}/messages`,
            {
              id: turn.id,
              question: turn.question,
              after,
              ...chatScope(destination),
            },
            controller.signal
          )
        );
        if (data.turn.id !== turn.id || !sameScope(data.turn, destination)) {
          throw new Error("Unexpected conversation reply");
        }
        setTurns((previous) =>
          previous.map((row) => (row.id === turn.id ? data.turn : row))
        );
        if (data.shortened) {
          setNotice("这次回答使用了节选后的近期对话。");
        }
      } catch (cause) {
        if (cause instanceof ConversationApiError && cause.status === 409) {
          await recoverConflict(turn);
        }
        setError(
          controller.signal.aborted ? "已停止等待这次回答。" : errorText(cause)
        );
      } finally {
        active.current = null;
        setRunning(false);
      }
    },
    [ready, remoteBusy, recoverConflict, month, canSelect]
  );

  const onNew = useCallback(
    async (message: AppendMessage) => {
      if (!ready || active.current || remoteBusy || !canSelect(month)) {
        return;
      }
      const question = message.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n")
        .trim();
      if (!question) {
        return;
      }
      if (isPeriodicRequest(question)) {
        writeDraft("", draftId);
        setPeriodic(question);
        return;
      }
      // Memory commands open a local confirmation form. Never append the
      // text to the shared transcript or send it as a holdings question.
      if (isPersonalMemoryRequest(question) || parseMemoryEdit(question)) {
        writeDraft("", draftId);
        setMemory(question);
        return;
      }
      // Keep hypothetical allocations on this host even when the composer
      // was in holdings chat. An explicit monthly review stays in its ledger.
      const destination =
        month === null && isAllocationScenarioRequest(question)
          ? allocationMode
          : month;
      if (destination !== month) {
        setMonth(destination);
      }
      const turn: ConversationTurn = {
        id: crypto.randomUUID(),
        question,
        answer: null,
        ...chatScope(destination),
      };
      setTurns((previous) => [...previous, turn]);
      writeDraft("", draftId);
      await run(turn, turns.at(-1)?.id ?? null, destination);
    },
    [ready, remoteBusy, run, turns, month, draftId, canSelect]
  );
  const retry = useCallback(async () => {
    const last = turns.at(-1);
    if (!(ready && last && sameScope(last, month)) || last.answer !== null) {
      await reload();
      return;
    }
    await run(last, turns.at(-2)?.id ?? null);
  }, [turns, ready, run, reload, month]);
  const older = useCallback(async () => {
    if (!before || paging) {
      return;
    }
    setPaging(true);
    try {
      const page = conversationPageSchema.parse(
        await conversationApi(`${path}?before=${before}`)
      );
      if (alive.current) {
        setTurns((previous) => [
          ...page.turns.filter(
            (turn) => !previous.some((row) => row.id === turn.id)
          ),
          ...previous,
        ]);
        setBefore(page.before);
      }
    } catch (cause) {
      if (alive.current) {
        setError(errorText(cause));
      }
    } finally {
      if (alive.current) {
        setPaging(false);
      }
    }
  }, [before, paging]);
  const cancel = useCallback(() => {
    active.current?.abort();
    return Promise.resolve();
  }, []);
  const lastTurn = turns.at(-1);
  const blocked = !ready || running || remoteBusy || ledger.pending;
  const reportBlocked =
    blocked ||
    blocksPeriodicReview(
      lastTurn,
      modelConfigured,
      ledger.snapshot,
      ledger.needsRead
    );
  const submitAllocation = useCallback(
    (question: string, after: string | null, entering = false) => {
      if (
        active.current ||
        blocked ||
        !canSelect(allocationMode) ||
        (!entering && month !== allocationMode) ||
        after !== (lastTurn?.id ?? null)
      ) {
        return;
      }
      const turn: ConversationTurn = {
        id: crypto.randomUUID(),
        local: true,
        allocation: true,
        question,
        answer: null,
      };
      figureTurn.current = turn.id;
      setTurns((previous) => [...previous, turn]);
      return run(turn, after, allocationMode);
    },
    [blocked, lastTurn, month, run, canSelect]
  );
  const sendReview = useCallback(
    (request: ReviewRequest, after: string | null) => {
      if (!validMonth(request.historyMonth)) {
        return;
      }
      const turn = { ...request, id: crypto.randomUUID() };
      figureTurn.current = turn.id;
      setTurns((previous) => [...previous, turn]);
      return run(turn, after, request.historyMonth);
    },
    [run]
  );
  const selectMonth = useCallback(
    (value: string | null, report?: MonthlyQuestion) => {
      if (active.current || blocked || !canSelect(value)) {
        return;
      }
      setMonth(value);
      setError("");
      setNotice("");
      setRecoveredDraft(null);
      if (report && value) {
        const request = startMonthlyReport(value, report, lastTurn);
        return request ? sendReview(request, lastTurn?.id ?? null) : undefined;
      }
      if (
        value === allocationMode &&
        !(lastTurn?.allocation && lastTurn.answer === null)
      ) {
        return submitAllocation(latestAllocation, lastTurn?.id ?? null, true);
      }
    },
    [blocked, lastTurn, sendReview, submitAllocation, canSelect]
  );
  const reviewEdition = useCallback(
    (value: string, question: string) => {
      const request = periodicRequest(value, question);
      if (active.current || reportBlocked || !request) {
        return;
      }
      selectMonth(value);
      return sendReview(request, lastTurn?.id ?? null);
    },
    [reportBlocked, lastTurn, selectMonth, sendReview]
  );
  // The welcome inbox opens before the shared transcript has loaded. Consume
  // its explicit click once, without replacing another device's pending turn.
  const pendingReview = useRef(initialReview);
  useEffect(() => {
    const request = pendingReview.current;
    if (!request || (!error && (!ready || ledger.pending))) {
      return;
    }
    pendingReview.current = null;
    if (error || reportBlocked || active.current) {
      const previous = lastTurn && turnMode(lastTurn);
      if (
        !remoteBusy &&
        lastTurn?.answer === null &&
        previous &&
        canSelect(previous)
      ) {
        selectMonth(previous);
      }
      setNotice(
        error
          ? "对话恢复后，请从定期复盘重新选择要查的问题。"
          : "请先处理上次提问，再从定期复盘继续查。"
      );
      return;
    }
    void sendReview(request, lastTurn?.id ?? null);
  }, [
    canSelect,
    error,
    lastTurn,
    ledger.pending,
    ready,
    remoteBusy,
    reportBlocked,
    selectMonth,
    sendReview,
  ]);
  function submitReview(request: ReviewRequest, after: string) {
    if (
      active.current ||
      blocked ||
      request.historyMonth !== month ||
      after !== lastTurn?.id
    ) {
      return;
    }
    return sendReview(request, after);
  }
  const calendarAction = bindReviewAction(
    calendarTarget(lastTurn, month, blocked),
    submitReview
  );
  const curveAction = bindCurveAction(lastTurn, month, blocked, submitReview);
  const interrupted = lastTurn?.answer === null && sameScope(lastTurn, month);
  const issue = error || (interrupted ? "上次提问还没有收到回答。" : "");
  const messages = useMemo(() => displayMessages(turns), [turns]);
  const runtime = useExternalStoreRuntime({
    messages,
    convertMessage,
    isDisabled: !ready || remoteBusy,
    isSendDisabled:
      running || remoteBusy || ledger.pending || !canSelect(month),
    isRunning: running,
    onNew,
    onCancel: cancel,
  });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <MiloThread
        allocationAction={allocationAction(
          lastTurn,
          month,
          blocked,
          submitAllocation
        )}
        calendarAction={calendarAction}
        clearPrompt={clearPrompt}
        curveAction={curveAction}
        error={remoteBusy ? "" : issue}
        habitsAction={bindReviewAction(
          habitsTarget(lastTurn, month, blocked),
          submitReview
        )}
        id={draftId}
        investigationAction={bindInvestigation(
          turns,
          month,
          blocked,
          submitReview
        )}
        ledger={ledger}
        local={local}
        model={model}
        modelConfigured={modelConfigured}
        month={month}
        notice={remoteBusy ? "Milo 正在完成这段对话的回答…" : notice}
        onMemory={openMemory}
        onOlder={before ? older : undefined}
        onPeriodic={openPeriodic}
        onRetry={retry}
        onSelectMonth={selectMonth}
        paging={paging}
        periodicButton={
          <PeriodicButton
            failed={inbox.failed}
            onOpen={openPeriodic}
            unread={inbox.unread}
          />
        }
        positionAction={bindReviewAction(
          positionTarget(lastTurn, month, blocked),
          submitReview
        )}
        ready={ready && !remoteBusy}
        recoveredDraft={recoveredDraft?.id === draftId ? recoveredDraft : null}
        resumeMonth={blocked ? null : resumeReviewMonth(lastTurn, month)}
        retryLabel={interrupted ? "重试" : "重新加载"}
        syncPrompt={syncPrompt}
        timelineAction={timelineAction(lastTurn, month, blocked, submitReview)}
      />
      {periodic !== null && (
        <PeriodicDialog
          command={periodic}
          onClose={closePeriodic}
          onReview={reportBlocked ? undefined : reviewEdition}
          onSync={blocked ? undefined : setSyncPrompt}
          onUpdate={inbox.refresh}
        />
      )}
      {memory !== null && (
        <MemoryDialog command={memory} onClose={closeMemory} />
      )}
    </AssistantRuntimeProvider>
  );
}
