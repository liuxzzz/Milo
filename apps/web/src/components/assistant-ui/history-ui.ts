import {
  type ConversationTurn,
  type LedgerStatus,
  type ThsMonthSummary,
  thsMonthKey,
  thsMonthSummarySchema,
} from "@milo/contracts";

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

export function canUseMode(mode: string | null, modelConfigured: boolean) {
  return mode === null
    ? modelConfigured
    : mode === allocationMode || validMonth(mode);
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

export function historyLabel(
  month: string,
  review: ConversationTurn["review"]
) {
  if (month === allocationMode) {
    if (review?.kind !== "holding-filings") {
      return "持仓分布";
    }
    return review.archive
      ? `历史披露 · 第 ${review.archive.number} 项委托`
      : "持仓财报";
  }
  if (review?.kind === "habits") {
    return "操作习惯";
  }
  if (review?.kind !== "ths") {
    return `所选月 ${month}`;
  }
  if (review.view === "curve" && review.curve) {
    return "收益曲线与最大回撤";
  }
  if (review.view === "calendar" && review.calendar) {
    return `盈亏日历 · ${review.calendar.month}`;
  }
  if (review.view === "trend" && review.trend) {
    return `多期盈亏 · ${review.trend.periods.length} 期`;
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
    return canUseMode(month, false) ? month : null;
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

export async function syncMonth(
  month: string,
  previous: ThsMonthSummary | undefined,
  signal: AbortSignal
) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(syncRequest(month, previous)),
    cache: "no-store",
    signal,
  });
  if (response.ok) {
    const result = thsMonthSummarySchema.parse(await response.json());
    if (result.month !== month) {
      throw new Error("Unexpected month");
    }
  }
  signal.throwIfAborted();
  return response;
}
