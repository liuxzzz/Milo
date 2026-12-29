import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type ConversationTurn,
  chatRequestSchema,
  conversationMessageSchema,
  type LedgerStatus,
  type ThsMonthSummary,
} from "@milo/contracts";
import {
  allocationMode,
  blocksPeriodicReview,
  canUseMode,
  chatScope,
  currentMonth,
  draftKey,
  hasThsHoldings,
  historyLabel,
  monthlyReports,
  readSelectedMonth,
  rememberFirstMonth,
  rememberReviewForReconnect,
  resumeReviewMonth,
  sameScope,
  savedReviewMonth,
  saveSelectedMonth,
  shouldImportOnOpen,
  startMonthlyReport,
  syncRequest,
  takeFirstMonth,
  validMonth,
  visibleTurn,
  welcomeReport,
  workspaceId,
} from "../components/assistant-ui/history-ui";
import { chatPayload } from "../lib/chat-context";

const noHoldings: LedgerStatus = {
  authorized: true,
  source: null,
  holdingCount: 0,
  importedAt: null,
};
const emptyThs = {
  ...noHoldings,
  source: "ths" as const,
  importedAt: "2025-01-01T08:00:00Z",
};

test("a saved month works without holdings, but neither model nor distribution can be selected or retried", () => {
  for (const snapshot of [
    null,
    noHoldings,
    { ...noHoldings, source: "ths" as const },
    { ...emptyThs, source: "csv" as const, holdingCount: 1 },
  ]) {
    for (const configured of [false, true]) {
      assert.equal(canUseMode(null, configured, snapshot), false);
      assert.equal(canUseMode(allocationMode, configured, snapshot), false);
      assert.ok(canUseMode("2025-01", configured, snapshot));
    }
    assert.equal(hasThsHoldings(snapshot), false);
  }
});

test("an unavailable holdings retry does not block a periodic report in a month-only workspace", () => {
  const pending = (mode: string | null) => ({
    ...chatScope(mode),
    id: randomUUID(),
    question: "继续",
    answer: null,
  });
  for (const mode of [null, allocationMode]) {
    const turn = pending(mode);
    assert.equal(blocksPeriodicReview(turn, true, noHoldings), false);
    assert.equal(blocksPeriodicReview(turn, true, emptyThs), true);
    assert.equal(
      blocksPeriodicReview(turn, false, emptyThs),
      mode === allocationMode
    );
    assert.equal(sameScope(turn, "2025-01"), false);
  }
  const monthly = pending("2025-01");
  assert.equal(blocksPeriodicReview(monthly, false, null), true);
  assert.equal(
    blocksPeriodicReview({ ...monthly, answer: "已完成" }, false, null),
    false
  );
  assert.equal(blocksPeriodicReview(undefined, true, emptyThs), false);
});

test("a failed ledger read keeps pending questions retryable until the holdings state is known", () => {
  for (const mode of [null, allocationMode, "2025-01"]) {
    const turn = {
      ...chatScope(mode),
      id: randomUUID(),
      question: "继续",
      answer: null,
    };
    assert.ok(blocksPeriodicReview(turn, true, null, true));
    assert.ok(blocksPeriodicReview(turn, true, noHoldings, true));
    assert.equal(
      blocksPeriodicReview(turn, true, noHoldings, false),
      mode === "2025-01"
    );
    assert.equal(
      blocksPeriodicReview({ ...turn, answer: "已完成" }, true, null, true),
      false
    );
  }
});

test("a confirmed empty THS snapshot remains usable even after authorization expires", () => {
  const snapshot = { ...emptyThs, authorized: false };
  assert.ok(hasThsHoldings(snapshot));
  assert.ok(canUseMode(allocationMode, false, snapshot));
  assert.ok(canUseMode(null, true, snapshot));
  assert.equal(canUseMode(null, false, snapshot), false);
});

test("month-only entry restores a saved selection or opens the latest available Beijing month", () => {
  const rows = ["2025-04", "2024-12", "2025-03", "2025-01"].map((month) => ({
    month,
  }));
  const latest = "2025-03";
  assert.equal(savedReviewMonth("2024-12", rows, latest), "2024-12");
  for (const mode of [null, allocationMode, "2025-02", "2025-04"]) {
    assert.equal(savedReviewMonth(mode, rows, latest), "2025-03");
  }
  assert.equal(savedReviewMonth("2025-03", [], latest), null);
  assert.equal(savedReviewMonth(null, [{ month: "2025-04" }], latest), null);
});

test("resume uses the last question's local month, not the displayed calendar or a holdings draft", () => {
  const month = "2025-11";
  const turn: ConversationTurn = {
    id: randomUUID(),
    ...chatScope(month),
    question: "10月的盈亏日历",
    answer: "10月的盈亏",
    review: {
      kind: "ths",
      month,
      revision: randomUUID(),
      view: "calendar",
      calendar: { month: "2025-10", revision: randomUUID(), accounts: [1] },
    },
  };
  for (const current of [null, allocationMode, "2025-10"]) {
    const target = resumeReviewMonth(turn, current);
    assert.equal(target, month);
    assert.notEqual(
      draftKey(workspaceId, current),
      draftKey(workspaceId, target)
    );
    const next = {
      id: randomUUID(),
      question: "那天的收益归因",
      answer: null,
      ...chatScope(target),
    };
    assert.deepEqual(JSON.parse(chatPayload([turn, next]).body), {
      local: true,
      historyMonth: month,
      review: turn.review,
      messages: [{ role: "user", content: next.question }],
    });
  }
  assert.equal(resumeReviewMonth(turn, month), null);
  assert.equal(resumeReviewMonth({ ...turn, answer: null }, null), month);
});

test("resuming cannot select a cloud, hidden, non-monthly, or invalid destination", () => {
  const row = { id: randomUUID(), question: "继续", answer: "回答" };
  const invalid: (ConversationTurn | undefined)[] = [
    undefined,
    row,
    { ...row, holdingsOnly: true },
    { ...row, local: true },
    { ...row, local: true, allocation: true },
    { ...row, local: true, historyMonth: allocationMode },
    { ...row, local: true, historyMonth: "9999-12" },
    { ...row, local: true, historyMonth: "2025-13" },
    { ...row, holdingsOnly: true, local: true, historyMonth: "2025-11" },
    { ...row, allocation: true, local: true, historyMonth: "2025-11" },
  ];
  for (const turn of invalid) {
    assert.equal(resumeReviewMonth(turn, null), null);
    assert.equal(resumeReviewMonth(turn, "2025-12"), null);
  }
});

test("welcome inbox keeps missing months as picker suggestions and never creates a question for them", () => {
  assert.deepEqual(welcomeReport("2025-11"), {
    kind: "sync",
    month: "2025-11",
  });
  for (const mode of ["", allocationMode, "2025-13", "9999-12"]) {
    assert.equal(welcomeReport(mode), null);
    assert.equal(welcomeReport(mode, "2025-10-27到2025-11-02的收益归因"), null);
  }
});

test("welcome inbox asks locally for all accounts over the original weekly interval without requiring a model or holdings", () => {
  const month = "2025-11";
  const previous: ConversationTurn = {
    id: randomUUID(),
    ...chatScope(month),
    question: "只看账户2",
    answer: "已筛选",
    review: {
      kind: "ths",
      month,
      account: 2,
      revision: randomUUID(),
      view: "trades",
    },
  };
  for (const topic of ["收益归因", "交易频率", "原则偏差"]) {
    const question = `2025-10-27到2025-11-02的${topic}`;
    const entry = welcomeReport(month, question);
    assert.ok(entry?.kind === "review");
    const turn = { ...entry.request, id: randomUUID() };
    for (const snapshot of [
      noHoldings,
      { ...emptyThs, source: "csv" as const },
      { ...emptyThs, authorized: false },
    ]) {
      assert.ok(canUseMode(turn.historyMonth, false, snapshot));
      assert.equal(
        shouldImportOnOpen(turn.historyMonth, snapshot, null),
        false
      );
    }
    assert.deepEqual(JSON.parse(chatPayload([previous, turn]).body), {
      local: true,
      historyMonth: month,
      messages: [{ role: "user", content: `全部账户，${question}` }],
    });
  }
});

test("monthly shortcuts stay local to the selected month and preserve same-month retries", () => {
  const month = "2025-11";
  const holding = {
    ...chatScope(null),
    id: randomUUID(),
    question: "持仓",
    answer: "持仓回答",
  };
  assert.deepEqual(
    monthlyReports.map(({ question }) => question),
    ["综合复盘", "操作习惯", "所选月资产变动"]
  );
  for (const { question } of monthlyReports) {
    for (const mode of [allocationMode, "", "2025-13", "9999-12"]) {
      assert.equal(startMonthlyReport(mode, question, undefined), null);
    }
    const launch = startMonthlyReport(month, question, undefined);
    assert.deepEqual(launch, {
      local: true,
      historyMonth: month,
      question,
      answer: null,
    });
    const pending = { ...launch, id: randomUUID() };
    assert.equal(startMonthlyReport(month, question, pending), null);
    assert.equal(
      startMonthlyReport("2025-10", question, pending)?.historyMonth,
      "2025-10"
    );
    assert.deepEqual(startMonthlyReport(month, question, holding), launch);
    assert.deepEqual(JSON.parse(chatPayload([holding, pending]).body), {
      local: true,
      historyMonth: month,
      messages: [{ role: "user", content: question }],
    });
  }
});

test("without a configured model only local destinations can be selected, sent or retried", () => {
  assert.equal(canUseMode(null, false, emptyThs), false);
  assert.equal(canUseMode(null, true, emptyThs), true);
  for (const mode of ["", "holdings", "2026-13", "9999-12"]) {
    assert.equal(canUseMode(mode, false, emptyThs), false);
    assert.equal(canUseMode(mode, true, emptyThs), false);
  }
  const question = "仅在本机查看";
  const old = {
    id: randomUUID(),
    question: "持仓问题",
    answer: null,
    ...chatScope(null),
  };
  for (const mode of [allocationMode, "2025-01"]) {
    assert.ok(canUseMode(mode, false, emptyThs));
    assert.ok(canUseMode(mode, true, emptyThs));
    assert.equal(sameScope(old, mode), false);
    const turn = {
      id: randomUUID(),
      question,
      answer: null,
      ...chatScope(mode),
    };
    assert.deepEqual(JSON.parse(chatPayload([old, turn]).body), {
      local: true,
      ...(mode === allocationMode
        ? { allocation: true }
        : { historyMonth: mode }),
      messages: [{ role: "user", content: question }],
    });
  }
});

test("a tab restores its review after refresh or OAuth without saving a model or holdings", (t) => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const entries = new Map<string, string>();
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => entries.set(key, value),
      removeItem: (key: string) => entries.delete(key),
    },
  });
  t.after(() => {
    if (prior) {
      Object.defineProperty(globalThis, "sessionStorage", prior);
    } else {
      Reflect.deleteProperty(globalThis, "sessionStorage");
    }
  });
  assert.equal(readSelectedMonth(workspaceId), null);
  for (const mode of [allocationMode, "2025-01"]) {
    saveSelectedMonth(workspaceId, mode);
    assert.deepEqual([...entries.values()], [mode]);
    assert.equal(readSelectedMonth(workspaceId), mode);
    assert.equal(readSelectedMonth(randomUUID()), null);
  }
  saveSelectedMonth(workspaceId, null);
  assert.equal(entries.size, 0);
  saveSelectedMonth(workspaceId, "holdings");
  assert.equal(readSelectedMonth(workspaceId), null);
  assert.equal(rememberFirstMonth("9999-12"), false);
  assert.equal(rememberFirstMonth(allocationMode), false);
  assert.equal(readSelectedMonth(workspaceId), null);
  assert.equal(rememberFirstMonth("2025-01"), true);
  const modeOnReturn = readSelectedMonth(workspaceId);
  assert.equal(modeOnReturn, allocationMode);
  assert.equal(
    shouldImportOnOpen(modeOnReturn, noHoldings, "connected"),
    false
  );
  assert.equal(savedReviewMonth(modeOnReturn, []), null);
  assert.equal(takeFirstMonth(), "2025-01");
  assert.equal(takeFirstMonth(), null);
  saveSelectedMonth(workspaceId, null);
  rememberReviewForReconnect(undefined);
  assert.equal(readSelectedMonth(workspaceId), allocationMode);
  rememberReviewForReconnect("2025-01");
  for (const missing of [undefined, "9999-12"]) {
    rememberReviewForReconnect(missing);
    const mode = readSelectedMonth(workspaceId);
    assert.equal(mode, "2025-01");
    assert.equal(shouldImportOnOpen(mode, noHoldings, "connected"), false);
  }
});

test("first month reconnect cannot start without tab storage or restore an invalid suggestion", (t) => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  t.after(() => {
    if (prior) {
      Object.defineProperty(globalThis, "sessionStorage", prior);
    } else {
      Reflect.deleteProperty(globalThis, "sessionStorage");
    }
  });
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    get() {
      throw new Error("storage unavailable");
    },
  });
  assert.equal(rememberFirstMonth("2025-01"), false);
  assert.equal(takeFirstMonth(), null);
  const removed: string[] = [];
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: () => "9999-12",
      removeItem: (key: string) => removed.push(key),
    },
  });
  assert.equal(takeFirstMonth(), null);
  assert.equal(removed.length, 1);
});

test("local entry skips imports even after authorization, and CSV always requires confirmation", () => {
  const empty = {
    authorized: true,
    source: null,
    holdingCount: 0,
    importedAt: null,
  };
  const snapshot = {
    ...empty,
    source: "ths" as const,
    holdingCount: 1,
    importedAt: "2025-01-01T08:00:00Z",
  };
  for (const callback of [null, "error", "connected"]) {
    for (const mode of [allocationMode, "2025-01"]) {
      assert.equal(shouldImportOnOpen(mode, empty, callback), false);
      assert.equal(shouldImportOnOpen(mode, snapshot, callback), false);
    }
    assert.equal(
      shouldImportOnOpen(null, { ...snapshot, source: "csv" }, callback),
      false
    );
    assert.equal(
      shouldImportOnOpen(null, { ...empty, authorized: false }, callback),
      false
    );
  }
  assert.equal(shouldImportOnOpen(null, empty, null), true);
  assert.equal(shouldImportOnOpen(null, empty, "error"), false);
  assert.equal(shouldImportOnOpen(null, snapshot, null), false);
  assert.equal(shouldImportOnOpen(null, snapshot, "connected"), true);
});

test("review month follows the Beijing calendar across a year boundary", () => {
  const last = currentMonth(new Date("2026-12-31T15:59:59Z"));
  const next = currentMonth(new Date("2026-12-31T16:00:00Z"));
  assert.equal(last, "2026-12");
  assert.equal(next, "2027-01");
  assert.ok(validMonth(last, next));
  assert.ok(validMonth(next, next));
  for (const value of ["2026-00", "2026-13", "2026-1", "", next]) {
    assert.equal(validMonth(value, last), false);
  }
});

test("review labels distinguish daily, range and paired records from the originating view", () => {
  const month = "2026-12";
  const revision = randomUUID();
  const base = { kind: "ths", month, revision } as const;
  const earlier = {
    start: "2026-12-01",
    end: "2026-12-04",
    versions: [revision],
  };
  const later = {
    start: "2026-12-07",
    end: "2026-12-11",
    versions: [revision],
  };
  const daily = {
    ...base,
    view: "contribution",
    period: { ...earlier, end: earlier.start },
  } as const;
  const range = { ...base, view: "positions", period: later } as const;
  const paired = {
    ...base,
    view: "comparison" as const,
    comparison: { earlier, later, filter: "gainToLoss" as const, choices: [1] },
  };
  const positions = {
    ...paired,
    comparison: { ...paired.comparison, snapshotAt: null },
  };
  assert.equal(historyLabel(month, undefined), "所选月 2026-12");
  assert.equal(
    historyLabel(month, { ...base, view: "trades" }),
    "所选月 2026-12"
  );
  assert.equal(historyLabel(month, daily), "单日归因");
  assert.equal(historyLabel(month, range), "区间仓位");
  assert.equal(historyLabel(month, paired), "两期盈亏");
  assert.equal(historyLabel(month, positions), "两期仓位");
  for (const [kind, topic] of [
    ["trades", "流水"],
    ["cleared", "清仓"],
  ] as const) {
    const windowRows = { kind, offset: 0, choices: [1], selected: 1 };
    assert.equal(historyLabel(month, { ...daily, windowRows }), `单日${topic}`);
    assert.equal(historyLabel(month, { ...range, windowRows }), `区间${topic}`);
    for (const origin of [paired, positions]) {
      const review = {
        ...origin,
        windowRows: { ...windowRows, side: "later" as const },
      };
      assert.equal(historyLabel(month, review), `两期${topic}`);
    }
  }
});

test("asset history labels use the requested interval even if the picker was on another month", () => {
  const month = "2025-11";
  const cash = {
    kind: "ths",
    month,
    revision: randomUUID(),
    view: "cash",
  } as const;
  const period = {
    start: "2025-09-01",
    end: "2025-09-30",
    versions: [randomUUID()],
  };
  assert.equal(historyLabel(month, cash), "所选月 2025-11");
  assert.equal(historyLabel(month, { ...cash, period }), "资产变动 · 2025-09");
  const range = {
    ...period,
    end: "2025-10-31",
    versions: [...period.versions, randomUUID()],
  };
  assert.equal(historyLabel(month, { ...cash, period: range }), "区间资产变动");
});

test("sync uses only the selected month's revision and preserves an empty history", () => {
  const saved: ThsMonthSummary = {
    month: "2026-10",
    revision: randomUUID(),
    through: "2026-10-31",
    importedAt: "2026-11-01T00:45:00Z",
    accountCount: 1,
    transactionCount: 0,
  };
  assert.deepEqual(syncRequest(saved.month), {
    month: saved.month,
    expectedRevision: null,
  });
  assert.deepEqual(syncRequest(saved.month, saved), {
    month: saved.month,
    expectedRevision: saved.revision,
  });
  assert.throws(() => syncRequest("2026-11", saved));
});

test("trend labels and R references retain their local chart context without forwarding it to holdings", () => {
  const month = "2026-12";
  const revision = randomUUID();
  const periods = [1, 8, 15].map((n) => {
    const start = `2026-12-${String(n).padStart(2, "0")}`;
    return { start, end: start, versions: [revision] };
  });
  const review: ConversationTurn["review"] = {
    kind: "ths",
    month,
    revision,
    view: "trend",
    trend: { periods, filters: ["dragging"], choices: [1] },
  };
  assert.equal(historyLabel(month, review), "多期盈亏 · 3 期");
  const previous: ConversationTurn = {
    ...chatScope(month),
    id: randomUUID(),
    question: "最近三周谁持续拖累收益？",
    answer: "R1 · 样例证券",
    review,
  };
  const next = (scope: string | null, question: string) =>
    chatRequestSchema.parse(
      JSON.parse(
        chatPayload([
          previous,
          { ...chatScope(scope), question, id: randomUUID(), answer: null },
        ]).body
      )
    );
  assert.deepEqual(next(month, "R1 第2期的交易流水").review, review);
  assert.deepEqual(next(null, "现在的持仓"), {
    holdingsOnly: true,
    messages: [{ role: "user", content: "现在的持仓" }],
  });
});

test("draft keys, outgoing requests and interrupted turns stay in their original mode and month", () => {
  const id = randomUUID();
  const scopes = [null, "2026-10", "2026-11"];
  assert.equal(draftKey(id, null), id);
  assert.equal(new Set(scopes.map((m) => draftKey(id, m))).size, 3);
  const base = { id, question: "查看记录", answer: null };
  assert.equal(visibleTurn(base), false);
  assert.equal(visibleTurn({ ...base, local: true }), false);
  for (const month of scopes) {
    const scope = chatScope(month);
    assert.deepEqual(
      scope,
      month ? { local: true, historyMonth: month } : { holdingsOnly: true }
    );
    conversationMessageSchema.parse({
      ...scope,
      id,
      after: null,
      question: base.question,
    });
    const turn = { ...base, ...scope };
    assert.ok(visibleTurn(turn));
    for (const selected of scopes) {
      assert.equal(sameScope(turn, selected), month === selected);
    }
  }
});

test("the shared timeline never forwards monthly data to holdings, CSV or a different month", () => {
  const monthly = (month: string): ConversationTurn => ({
    id: randomUUID(),
    question: "private question",
    answer: "private answer",
    ...chatScope(month),
    review: {
      kind: "ths",
      month,
      revision: randomUUID(),
      view: "trades",
      account: 2,
      offset: 6,
    },
  });
  const october = monthly("2026-10");
  const timeline = [
    october,
    {
      id: randomUUID(),
      question: "持仓",
      answer: "持仓回答",
      ...chatScope(null),
    },
    monthly("2026-11"),
  ];
  const ask = (
    mode: Pick<ConversationTurn, "local" | "historyMonth" | "holdingsOnly">
  ) => {
    const current = {
      id: randomUUID(),
      question: "继续",
      answer: null,
      ...mode,
    };
    return chatRequestSchema.parse(
      JSON.parse(chatPayload([...timeline, current]).body)
    );
  };
  const question = { role: "user", content: "继续" };
  assert.deepEqual(ask(chatScope("2026-10")), {
    local: true,
    historyMonth: "2026-10",
    review: october.review,
    messages: [question],
  });
  assert.deepEqual(ask({ local: true }), { local: true, messages: [question] });
  assert.deepEqual(ask(chatScope(null)), {
    holdingsOnly: true,
    messages: [
      { role: "user", content: "持仓" },
      { role: "assistant", content: "持仓回答" },
      question,
    ],
  });
});
