import { isDeepStrictEqual } from "node:util";
import {
  type ChatResponse,
  type ReviewScope,
  type StoredThsMonth,
  timelinePageSize,
} from "@milo/contracts";
import { thsTradeSide } from "@milo/domain";
import { nextPage } from "./review-query.js";
import { closureReport } from "./ths-closure-report.js";
import { requestedCycle } from "./ths-cycle-choice.js";
import {
  type ClosingTarget,
  type CycleEvidence,
  collectCycle,
  type ReadThsRange,
  staleHistory,
} from "./ths-cycle-evidence.js";
import {
  type CyclePage,
  cycleOffset,
  cycleResponse,
} from "./ths-cycle-text.js";
import { checkOpenSale } from "./ths-open-sale.js";
import type { PeriodTurn } from "./ths-period-review.js";
import type { ReadPositionSnapshots } from "./ths-position-review.js";
import { backToTimeline, previousPage } from "./ths-timeline.js";
import {
  recognized,
  requestedAction,
  rowTag,
  stepTag,
} from "./ths-window-query.js";
import type {
  WindowClosing,
  WindowSource,
  WindowTrade,
} from "./ths-window-rows.js";
import { operationMatches } from "./ths-window-rows.js";
import { type Rows, tradeDetail } from "./ths-window-text.js";

type Scope = Extract<ReviewScope, { kind: "ths" }>;
type WindowScope = Scope & { windowRows: NonNullable<Scope["windowRows"]> };
type Item = WindowTrade | WindowClosing;
const side = { earlier: "前期", later: "后期", period: "所选区间" };
const extraNumber = /\d/u;
const summary = /完整复盘|清仓复盘|整个持有期|从建仓到清仓/u;
const follow =
  /到底|核对|分摊|整个|从建仓到清仓|加仓|减仓|几次|几笔|几股|原因|如何|盈利|亏损|算出|计算|余下|该笔|刚才|这次|当时|有没有/gu;
const invalid =
  "请指定本次持有期的一条 T 编号，或回复「完整复盘」查看全部流水。";

function navigation(q: string) {
  return nextPage.test(q) || previousPage.test(q) || backToTimeline.test(q);
}

function cycleQuestion(scope: WindowScope, q: string) {
  if (navigation(q) || requestedCycle(q) !== undefined) {
    return true;
  }
  const tag = rowTag.exec(q)?.[0].toUpperCase();
  const { kind, selected } = scope.windowRows;
  const expected = `${kind === "trades" ? "L" : "D"}${selected}`;
  if (tag && (tag !== expected || stepTag.test(q))) {
    return false;
  }
  const rest = q.replace(rowTag, " ").replace(stepTag, " ");
  return (
    q.trim().length > 0 &&
    !extraNumber.test(rest) &&
    recognized(rest.replace(follow, " "))
  );
}

function isTrade(item: Item): item is WindowTrade {
  return "date" in item.row;
}

function validSelection(
  scope: WindowScope,
  windows: WindowSource[],
  item: Item
) {
  const { selected, choices, kind } = scope.windowRows;
  const date = isTrade(item) ? item.row.date : item.row.closeDate;
  const source = windows.find(
    (w) => w.side === item.side && w.start <= date && date <= w.end
  );
  const month = source?.months.find((m) => m.month === item.month.month);
  const book = month?.accounts[item.sourceAccount - 1];
  const row =
    kind === "trades"
      ? book?.transactions[item.entry - 1]
      : book?.cleared?.[item.entry - 1];
  return (
    selected &&
    choices.includes(selected) &&
    month?.revision === item.month.revision &&
    book?.externalId === item.book.externalId &&
    (!scope.account || scope.account === item.account) &&
    (!scope.symbol || scope.symbol === item.row.symbol) &&
    isDeepStrictEqual(row, item.row)
  );
}

// A reduction in the first period may close in the second. A closing in
// the gap is not a candidate, even when its month is already available.
function closingForSale(windows: WindowSource[], sale: WindowTrade) {
  const { date, symbol } = sale.row;
  let match: WindowClosing | undefined;
  for (const window of windows) {
    for (const month of window.months) {
      const index = month.accounts.findIndex(
        (candidate) =>
          candidate.externalId === sale.book.externalId &&
          candidate.kind === "stock"
      );
      const book = month.accounts[index];
      if (!book?.cleared) {
        continue;
      }
      for (const [n, row] of book.cleared.entries()) {
        if (
          row.symbol !== symbol ||
          row.openDate > date ||
          row.closeDate < date ||
          row.closeDate < window.start ||
          row.closeDate > window.end
        ) {
          continue;
        }
        if (match) {
          return null;
        }
        match = {
          account: sale.account,
          sourceAccount: index + 1,
          month,
          book,
          entry: n + 1,
          side: window.side,
          row,
        };
      }
    }
  }
  return match;
}

function pinnedMonths(
  turn: PeriodTurn,
  scope: WindowScope,
  windows: WindowSource[]
) {
  const pinned = new Map([[turn.data.month, turn.data]]);
  for (const window of windows) {
    const expected =
      window.side === "period" ? scope.period : scope.comparison?.[window.side];
    if (
      !expected ||
      expected.start !== window.start ||
      expected.end !== window.end ||
      expected.versions.length !== window.months.length
    ) {
      return;
    }
    for (const [index, month] of window.months.entries()) {
      const prior = pinned.get(month.month);
      if (
        expected.versions[index] !== month.revision ||
        (prior && prior.revision !== month.revision)
      ) {
        return;
      }
      pinned.set(month.month, month);
    }
  }
  return pinned;
}

// Use one continuous read for the holding period, including intervening
// months absent from the two windows. Never combine two revisions of a book.
function cycleHistory(
  turn: PeriodTurn,
  pinned: Map<string, StoredThsMonth>
): ReadThsRange {
  return async (first, last) => {
    const months = turn.readRange
      ? await turn.readRange(first, last)
      : [...pinned.values()]
          .filter((m) => m.month >= first && m.month <= last)
          .sort((a, b) => a.month.localeCompare(b.month));
    for (const month of months) {
      const expected = pinned.get(month.month);
      if (expected && expected.revision !== month.revision) {
        // A missing anchor is rejected as stale by collectCycle.
        return [];
      }
    }
    return months;
  };
}

function replayPage(q: string, replay: WindowScope["windowRows"]["replay"]) {
  if (!replay) {
    return "请先回复「完整复盘」查看持有期流水，再翻页。";
  }
  if (backToTimeline.test(q)) {
    return { offset: replay.step ? cycleOffset(replay.step) : replay.offset };
  }
  if (replay.step) {
    return "请先回复「返回时间线」回到当笔所在页，或回复「完整复盘」从头查看持有期流水，再翻页。";
  }
  const delta = previousPage.test(q) ? -timelinePageSize : timelinePageSize;
  return { offset: replay.offset + delta };
}

function cyclePage(
  q: string,
  scope: WindowScope,
  item: Item,
  evidence: CycleEvidence
): CyclePage | string {
  const { replay } = scope.windowRows;
  const choice = requestedCycle(q);
  if (choice !== undefined) {
    return { offset: 0, cycleNumber: choice };
  }
  if (navigation(q)) {
    return replayPage(q, replay);
  }
  const tag = stepTag.exec(q)?.[0];
  const original = rowTag.test(q);
  if (!tag && (summary.test(q) || (original && !isTrade(item)))) {
    return { offset: 0 };
  }
  let step = tag ? Number(tag.slice(1)) : replay?.step;
  if (
    isTrade(item) &&
    (original || (!step && (!replay || q.includes("这笔卖出"))))
  ) {
    step =
      evidence.rows.findIndex(
        (r) =>
          r.month === item.month.month &&
          r.account === item.sourceAccount &&
          r.entry === item.entry
      ) + 1;
    if (!step) {
      return "清仓证据中没有这笔卖出，无法核对单笔成本与盈亏。";
    }
  }
  return {
    offset: step ? 0 : (replay?.offset ?? 0),
    step,
    cycleNumber: step ? undefined : replay?.cycleNumber,
  };
}

function origin(scope: WindowScope, item: Item) {
  const trade = isTrade(item);
  const ref = trade ? "流水 #" : "清仓 C";
  return `${trade ? "L" : "D"}${scope.windowRows.selected} · ${side[item.side]} · 当前账户 ${item.account} · 原月报 ${item.month.month} · ${ref}${item.sourceAccount}-${item.entry}`;
}

function replayIssue(
  scope: WindowScope,
  evidence: CycleEvidence,
  index: number | undefined,
  q: string
): string | undefined {
  const action = requestedAction(q);
  const step = index && evidence.rows[index - 1];
  if (
    action === null ||
    (action && step && !operationMatches(step.row.operation, action))
  ) {
    return "请核对本次持有期内的 T 编号与买卖方向。";
  }
  const rangeCount = scope.comparison
    ? scope.comparison.earlier.versions.length +
      scope.comparison.later.versions.length
    : (scope.period?.versions.length ?? 0);
  // Keep the combined version list within the same transport budget as a period.
  if (rangeCount + evidence.versions.length > 1200) {
    return "持有期和查询范围合计过长，请缩短查询区间，或在清仓月直接查清仓复盘。";
  }
}

type SaleTurn = PeriodTurn & {
  closureLimit?: number;
  positionSnapshots?: ReadPositionSnapshots | undefined;
};

async function openSale(
  turn: SaleTurn,
  scope: WindowScope,
  rows: Rows,
  item: WindowTrade,
  q: string
): Promise<ChatResponse> {
  if (
    scope.windowRows.replay ||
    summary.test(q) ||
    stepTag.test(q) ||
    navigation(q) ||
    requestedCycle(q) !== undefined
  ) {
    return {
      text: `${origin(scope, item)}\n\n所查区间内未找到唯一对应的清仓记录，无法还原完整持有期。`,
      review: scope,
    };
  }
  const source = rows.windows.find((w) => w.side === item.side);
  if (!source) {
    return { text: staleHistory };
  }
  const check = await checkOpenSale({
    source,
    scope,
    book: item.book,
    row: item.row,
    read: turn.positionSnapshots,
    signal: turn.signal,
  });
  if (check.stale) {
    return { text: check.text };
  }
  if (!check.snapshotAt) {
    return tradeDetail(
      rows,
      scope,
      item,
      `所查区间内未找到唯一对应的清仓记录。${check.text}暂时无法核对这笔卖出的已实现盈亏。`
    );
  }
  const page = { ...scope.windowRows, saleSnapshotAt: check.snapshotAt };
  return tradeDetail(rows, { ...scope, windowRows: page }, item, check.text);
}

function supportedRow(item: Item) {
  return (
    item.book.kind === "stock" &&
    item.row.symbol &&
    (!isTrade(item) || thsTradeSide(item.row.operation) === "卖出")
  );
}

function closingHeading(closing: WindowClosing, label: string) {
  const count = closing.row.cycleCount;
  const source = count && count > 1 ? "汇总记录的最后一次清仓" : "清仓";
  return `${label}\n\n${source}在${side[closing.side]}，以下清仓编号和账户序号按 ${closing.month.month} 原月报列示。持有期盈亏覆盖从建仓到清仓的全部流水，不代表区间盈亏。`;
}

export async function windowCycle(
  turn: SaleTurn,
  scope: WindowScope,
  rows: Rows,
  item: Item,
  q: string
): Promise<ChatResponse> {
  const { windows } = rows;
  turn.signal.throwIfAborted();
  const reply = (text: string) => ({ text, review: scope });
  if (!cycleQuestion(scope, q)) {
    return reply(invalid);
  }
  const pinned = pinnedMonths(turn, scope, windows);
  if (!pinned) {
    return { text: staleHistory };
  }
  if (!validSelection(scope, windows, item)) {
    return { text: "选中的记录已变化，请重新查询流水或清仓记录。" };
  }
  const label = origin(scope, item);
  if (!supportedRow(item)) {
    return reply(`${label}\n\n请指定股票账户的普通卖出流水或清仓记录。`);
  }
  const closing = isTrade(item) ? closingForSale(windows, item) : item;
  if (closing === undefined && isTrade(item)) {
    return openSale(turn, scope, rows, item, q);
  }
  if (!closing) {
    return reply(
      `${label}\n\n所查区间内未找到唯一对应的清仓记录，无法核对该笔卖出的成本与已实现盈亏。请核对清仓日期或扩大查询范围。`
    );
  }
  const heading = closingHeading(closing, label);
  if (!closing.row.cycleCount) {
    return reply(`${heading}\n\n月报缺少清仓次数，请重新同步清仓月。`);
  }
  const target: ClosingTarget = {
    account: closing.sourceAccount,
    index: closing.entry,
    book: closing.book,
    closing: closing.row,
  };
  const evidence = await collectCycle(
    closing.month,
    target,
    cycleHistory(turn, pinned),
    turn.signal,
    scope.windowRows.replay?.versions
  );
  if (typeof evidence === "string") {
    return evidence === staleHistory
      ? { text: evidence }
      : reply(`${heading}\n\n${evidence}`);
  }
  if (turn.closureLimit) {
    const { replay } = scope.windowRows;
    return closureReport(
      turn,
      {
        month: closing.month.month,
        revision: closing.month.revision,
        account: target.account,
        index: target.index,
        step: replay?.step,
        cycleNumber: replay?.cycleNumber,
        versions: evidence.versions,
        pinned: [...pinned.values()],
      },
      turn.closureLimit
    );
  }
  const page = cyclePage(q, scope, item, evidence);
  if (typeof page === "string") {
    return reply(page);
  }
  const issue = replayIssue(scope, evidence, page.step, q);
  if (issue) {
    return reply(issue);
  }
  // The monthly renderer uses these accounts to redact free-form notes and
  // labels. Include names from the selected directory and both windows too.
  const accounts = [
    ...evidence.accounts,
    ...Array.from(pinned.values()).flatMap((m) => m.accounts),
  ];
  const result = cycleResponse(
    { ...closing.month, accounts },
    target,
    { ...evidence, accounts },
    page
  );
  if (result.review?.kind !== "ths" || !result.review.cycle) {
    return reply(result.text);
  }
  const replay = {
    step: result.review.cycle.step,
    ...(result.review.cycle.cycleNumber && {
      cycleNumber: result.review.cycle.cycleNumber,
    }),
    offset: result.review.offset ?? 0,
    versions: evidence.versions,
  };
  return {
    ...result,
    text: `${heading}\n\n${result.text}`,
    review: {
      ...scope,
      windowRows: { ...scope.windowRows, replay, saleSnapshotAt: undefined },
    },
  };
}
