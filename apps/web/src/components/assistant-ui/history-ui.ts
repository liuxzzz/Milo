import {
  type ConversationTurn,
  type LedgerStatus,
  type ThsMonthSummary,
  thsMonthKey,
  thsMonthSummarySchema,
} from "@milo/contracts";
import { submitLedgerSync } from "@/lib/ledger-sync";
import type { ReviewRequest } from "./review-action";

const beijingMonth = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
});

// Only the UI stores this key. Requests use a separate flag and never
// pass it as a ledger month.
export const allocationMode = "allocation";
// One shared conversation, with a separate destination in each browser tab.
export const workspaceId = "7301469a-ed97-48b1-a2df-70d0bbe7ba35";

export function hasThsHoldings(
  snapshot: LedgerStatus | null
): snapshot is LedgerStatus & { source: "ths"; importedAt: string } {
  return snapshot?.source === "ths" && Boolean(snapshot.importedAt);
}

export function canUseMode(
  mode: string | null,
  modelConfigured: boolean,
  snapshot: LedgerStatus | null
) {
  if (mode === null || mode === allocationMode) {
    return (
      hasThsHoldings(snapshot) && (mode === allocationMode || modelConfigured)
    );
  }
  return validMonth(mode);
}

export function savedReviewMonth(
  preferred: string | null,
  rows: Pick<ThsMonthSummary, "month">[],
  latest = currentMonth()
) {
  let newest: string | null = null;
  for (const { month } of rows) {
    if (!validMonth(month, latest)) {
      continue;
    }
    if (month === preferred) {
      return month;
    }
    if (!newest || month > newest) {
      newest = month;
    }
  }
  return newest;
}

// Opening a local review, even after OAuth, must never import holdings.
export function shouldImportOnOpen(
  mode: string | null,
  status: LedgerStatus,
  callback: string | null
) {
  return (
    mode === null &&
    status.authorized &&
    status.source !== "csv" &&
    callback !== "error" &&
    (callback === "connected" || !status.importedAt)
  );
}

export function currentMonth(date = new Date()) {
  return beijingMonth.format(date);
}

export function validMonth(value: string, latest = currentMonth()) {
  return thsMonthKey.safeParse(value).success && value <= latest;
}

export function chatScope(month: string | null) {
  if (month === allocationMode) {
    return { local: true, allocation: true } as const;
  }
  return month === null
    ? ({ holdingsOnly: true } as const)
    : ({ local: true, historyMonth: month } as const);
}

// A missing-month reminder is only a picker suggestion. Never restore it
// as the active scope before the owner confirms a sync or opens saved data.
export type WelcomeReport =
  | { kind: "sync"; month: string }
  | { kind: "review"; request: ReviewRequest };

export function periodicRequest(
  month: string,
  question: string
): ReviewRequest | null {
  if (!validMonth(month)) {
    return null;
  }
  return {
    question: `全部账户，${question}`,
    historyMonth: month,
    local: true,
    answer: null,
  };
}

export function welcomeReport(
  month: string,
  question?: string
): WelcomeReport | null {
  if (question === undefined) {
    return validMonth(month) ? { kind: "sync", month } : null;
  }
  const request = periodicRequest(month, question);
  return request && { kind: "review", request };
}

export const monthlyReports = [
  {
    label: "综合复盘",
    detail: "查盈亏来源、回撤与操作偏差",
    question: "综合复盘",
  },
  {
    label: "查看操作习惯",
    detail: "交易风格、频率与原则偏差",
    question: "操作习惯",
  },
  {
    label: "查看资产变动",
    detail: "净转入、投资盈亏与差额",
    question: "所选月资产变动",
  },
] as const;
export type MonthlyQuestion = (typeof monthlyReports)[number]["question"];

export function startMonthlyReport(
  month: string,
  question: MonthlyQuestion,
  latest: ConversationTurn | undefined
): ReviewRequest | null {
  if (
    !validMonth(month) ||
    (latest?.answer === null && sameScope(latest, month))
  ) {
    return null;
  }
  return { local: true, historyMonth: month, question, answer: null };
}

function allocationLabel(review: ConversationTurn["review"]) {
  if (review?.kind !== "holding-filings") {
    return "持仓分布";
  }
  return review.archive
    ? `历史披露 · 第 ${review.archive.number} 项委托`
    : "持仓财报";
}

export function historyLabel(
  month: string,
  review: ConversationTurn["review"]
) {
  if (month === allocationMode) {
    return allocationLabel(review);
  }
  if (review?.kind === "investigation") {
    return "综合复盘";
  }
  if (review?.kind === "habits") {
    return "操作习惯";
  }
  if (review?.kind !== "ths") {
    return `所选月 ${month}`;
  }
  if (review.closures) {
    return "清仓比较";
  }
  if (review.view === "curve" && review.curve) {
    return review.drawdownPage ? "回撤逐日归因" : "收益曲线与最大回撤";
  }
  if (review.view === "calendar" && review.calendar) {
    return `盈亏日历 · ${review.calendar.month}`;
  }
  if (review.view === "trend" && review.trend) {
    return `多期盈亏 · ${review.trend.periods.length} 期`;
  }
  if (review.view === "cash" && review.period) {
    const start = review.period.start.slice(0, 7);
    const end = review.period.end.slice(0, 7);
    return start === end ? `资产变动 · ${start}` : "区间资产变动";
  }
  if (!(review.comparison || review.period)) {
    return `所选月 ${month}`;
  }
  return windowLabel(review);
}

function windowLabel(
  review: Extract<ConversationTurn["review"], { kind: "ths" }>
) {
  const rows = review.windowRows;
  const detail = rows && (rows.kind === "trades" ? "流水" : "清仓");
  if (review.comparison) {
    const topic = review.comparison.snapshotAt === undefined ? "盈亏" : "仓位";
    return `两期${detail ?? topic}`;
  }
  const range = review.period?.start === review.period?.end ? "单日" : "区间";
  const topic = review.view === "positions" ? "仓位" : "归因";
  return `${range}${detail ?? topic}`;
}

// Legacy CSV and research turns are never displayed or retried in this chat.
export function turnMode(turn: ConversationTurn) {
  if (turn.holdingsOnly) {
    return turn.local || turn.historyMonth || turn.allocation
      ? undefined
      : null;
  }
  if (!turn.local || turn.historyMonth === allocationMode) {
    return;
  }
  if (turn.allocation) {
    return turn.historyMonth ? undefined : allocationMode;
  }
  return turn.historyMonth;
}

export function visibleTurn(turn: ConversationTurn) {
  return turnMode(turn) !== undefined;
}

// Only the shared conversation's last turn can resume its follow-ups. A
// chart may display a different month from the one that owns the question.
export function resumeReviewMonth(
  latest: ConversationTurn | undefined,
  current: string | null
) {
  const mode = latest && turnMode(latest);
  return mode && mode !== current && validMonth(mode) ? mode : null;
}

// Only a confirmed absence of holdings makes a holdings retry unavailable.
// A failed status read must not let a report displace the unfinished turn.
export function blocksPeriodicReview(
  turn: ConversationTurn | undefined,
  modelConfigured: boolean,
  snapshot: LedgerStatus | null,
  needsRead = false
) {
  if (turn?.answer !== null) {
    return false;
  }
  const mode = turnMode(turn);
  return (
    mode !== undefined &&
    (needsRead || canUseMode(mode, modelConfigured, snapshot))
  );
}

export function sameScope(turn: ConversationTurn, month: string | null) {
  return turnMode(turn) === month;
}

export function draftKey(id: string, month: string | null) {
  if (month === allocationMode) {
    return `${id}.allocation`;
  }
  return month ? `${id}.history.${month}` : id;
}

export function readSelectedMonth(id: string) {
  try {
    const month = sessionStorage.getItem(`milo.chat.month.${id}`);
    return month && (month === allocationMode || validMonth(month))
      ? month
      : null;
  } catch {
    return null;
  }
}

export function saveSelectedMonth(id: string, month: string | null) {
  try {
    const key = `milo.chat.month.${id}`;
    if (month) {
      sessionStorage.setItem(key, month);
    } else {
      sessionStorage.removeItem(key);
    }
  } catch {
    // The active tab keeps the selection in memory if storage is unavailable.
  }
}

// Reconnecting from the monthly picker must not start a holdings import.
// A month that failed its first sync has no local data to open yet.
export function rememberReviewForReconnect(saved: string | undefined) {
  const previous = readSelectedMonth(workspaceId) ?? allocationMode;
  saveSelectedMonth(workspaceId, saved && validMonth(saved) ? saved : previous);
}

// A first month awaiting authorization is only a picker suggestion. It must
// never be restored as an active review or cause an automatic holdings sync.
const firstMonthKey = "milo.chat.first-month";

export function rememberFirstMonth(month: string) {
  if (!validMonth(month)) {
    return false;
  }
  try {
    saveSelectedMonth(workspaceId, allocationMode);
    if (readSelectedMonth(workspaceId) !== allocationMode) {
      return false;
    }
    sessionStorage.setItem(firstMonthKey, month);
    return true;
  } catch {
    return false;
  }
}

export function takeFirstMonth() {
  try {
    const month = sessionStorage.getItem(firstMonthKey);
    sessionStorage.removeItem(firstMonthKey);
    return month && validMonth(month) ? month : null;
  } catch {
    return null;
  }
}

const url = "/api/ledger/history";
const summaries = thsMonthSummarySchema.array();

export async function savedMonths(signal: AbortSignal) {
  const response = await fetch(url, { cache: "no-store", signal });
  if (!response.ok) {
    throw new Error("History unavailable");
  }
  return summaries.parse(await response.json());
}

export function syncRequest(month: string, previous?: ThsMonthSummary) {
  if (previous && previous.month !== month) {
    throw new Error("Unexpected month");
  }
  return { month, expectedRevision: previous?.revision ?? null };
}

export function syncMonth(
  month: string,
  previous: ThsMonthSummary | undefined,
  signal: AbortSignal
) {
  const body = JSON.stringify(syncRequest(month, previous));
  return submitLedgerSync(
    "月报",
    () =>
      fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        cache: "no-store",
        signal,
      }),
    (value) => {
      const result = thsMonthSummarySchema.parse(value);
      if (result.month !== month) {
        throw new Error("Unexpected month");
      }
      return result;
    },
    signal
  );
}
