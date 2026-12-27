import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  reviewDrawdownDaysSchema as daysSchema,
  drawdownPageSize,
  type ReviewDrawdownDays,
  chatRequestSchema as requestSchema,
  chatResponseSchema as responseSchema,
  conversationTurnSchema as savedTurn,
  reviewScopeSchema as scopeSchema,
} from "@milo/contracts";

const month = "2026-11";
const revision = randomUUID();
const october = randomUUID();
const curve = {
  start: "2026-09-01",
  end: "2026-11-30",
  versions: [randomUUID(), october, revision],
  accounts: [1],
};
const trough = "2026-10-20";
const missing = {
  date: "2026-10-13",
  profit: null,
  drawdownPct: null,
  entries: 1,
  status: "incomplete",
} as const;
const conflict = {
  ...missing,
  date: "2026-10-15",
  profit: "-4",
  drawdownPct: "15",
  status: "mismatch",
} as const;
const matched = {
  ...conflict,
  date: trough,
  status: "matched",
  profit: "-6",
  drawdownPct: "25",
  drag: { label: "青山工业", profit: "-9", ties: 1 },
  gain: { label: "海岸科技", profit: "3", ties: 1 },
} as const;
const drawdownDays: ReviewDrawdownDays = {
  account: 1,
  currency: "CNY",
  peak: "2026-09-29",
  start: "2026-09-30",
  trough,
  offset: drawdownPageSize,
  count: drawdownPageSize + 3,
  items: [missing, conflict, matched],
};
const drawdownPage = {
  offset: drawdownDays.offset,
  dates: drawdownDays.items.map((d) => d.date),
};
const base = { kind: "ths", month, revision, account: 1 };
const review = { ...base, view: "curve", curve, drawdownPage };
const text = "回撤期间的逐日归因";
const result = { review, drawdownDays };
const response = { text, ...result };
const local = { local: true, historyMonth: month };
const id = randomUUID();
const turn = { ...result, ...local, question: text, answer: text, id };
const items = [{ label: "A", amount: "1" }];
const charts = [{ title: "期间盈亏贡献", currency: "CNY", count: 1, items }];

test("only an answered local turn stores the card and only its scope travels back", () => {
  assert.deepEqual(responseSchema.parse(response), response);
  assert.deepEqual(savedTurn.parse(turn), turn);
  const messages = [{ role: "user", content: "上一页" }];
  const request = { ...local, review, messages };
  assert.ok(requestSchema.safeParse(request).success);
  for (const patch of [
    { drawdownDays },
    { local: undefined },
    { historyMonth: "2026-10" },
  ]) {
    assert.equal(
      requestSchema.safeParse({ ...request, ...patch }).success,
      false
    );
  }
  for (const patch of [
    { local: undefined },
    { answer: null },
    { confirmingDraftId: randomUUID() },
  ]) {
    assert.equal(savedTurn.safeParse({ ...turn, ...patch }).success, false);
  }
});

test("the card must match the pinned month, account and exact dates on this page", () => {
  const stale = {
    ...drawdownPage,
    dates: ["2026-10-12", conflict.date, trough],
  };
  for (const patch of [
    { review: undefined },
    { review: { ...review, revision: randomUUID() } },
    { review: { ...review, drawdownPage: stale } },
    { review: { ...review, drawdownPage: { ...drawdownPage, offset: 0 } } },
    { drawdownDays: { ...drawdownDays, account: 2 } },
    { drawdownDays: { ...drawdownDays, start: "2026-10-01" } },
    { draftId: randomUUID() },
    { charts },
  ]) {
    assert.equal(
      responseSchema.safeParse({ ...response, ...patch }).success,
      false
    );
    assert.equal(savedTurn.safeParse({ ...turn, ...patch }).success, false);
  }
});

test("only reconciled dates may have signed contributions and the final date must be the trough", () => {
  for (const change of [
    { status: "incomplete" },
    { status: "mismatch" },
    { profit: null },
    { drag: { ...matched.drag, profit: "9" } },
    { gain: { ...matched.gain, profit: "-3" } },
    { date: "2026-10-19" },
    { drawdownPct: "0" },
    { drawdownPct: "101" },
  ]) {
    const rows = [missing, conflict, { ...matched, ...change }];
    const card = { ...drawdownDays, items: rows };
    assert.equal(daysSchema.safeParse(card).success, false);
  }
});

const period = { start: trough, end: trough, versions: [october] };
const curveOrigin = { source: curve, account: 1, drawdownPage };
const day = { ...base, view: "contribution", period, curveOrigin };
const detail = { ...turn, review: day, drawdownDays: undefined };

test("a day selected from the second page keeps the matching October revision and curve source", () => {
  const otherPage = { offset: 0, dates: ["2026-10-09"] };
  assert.ok(savedTurn.safeParse(detail).success);
  const messages = [{ role: "user", content: "返回回撤明细" }];
  const remote = { review: day, messages };
  assert.equal(requestSchema.safeParse(remote).success, false);
  assert.ok(requestSchema.safeParse({ ...remote, ...local }).success);
  for (const patch of [{ local: undefined }, { answer: null }]) {
    assert.equal(savedTurn.safeParse({ ...detail, ...patch }).success, false);
  }
  for (const patch of [
    { period: { ...period, versions: [randomUUID()] } },
    { period: { ...period, start: conflict.date } },
    { period: { ...period, start: "2026-10-09", end: "2026-10-09" } },
    { curveOrigin: { ...curveOrigin, account: 2 } },
    { curveOrigin: { ...curveOrigin, drawdownPage: otherPage } },
  ]) {
    assert.equal(scopeSchema.safeParse({ ...day, ...patch }).success, false);
  }
});

test("a selected day supports cash, trades and positions without becoming a draft or a monthly detail", () => {
  const cash = { ...day, view: "cash", cashDetail: true };
  const position = { snapshotAt: null, choices: [] };
  const positions = { ...day, view: "positions", position };
  const windowRows = { kind: "trades", offset: 0, choices: [1], selected: 1 };
  const trades = { ...day, windowRows };
  const valid = (scope: unknown, extra: Record<string, unknown> = {}) => {
    const answer = responseSchema.safeParse({ text, review: scope, ...extra });
    const saved = savedTurn.safeParse({ ...detail, review: scope, ...extra });
    assert.equal(answer.success, saved.success);
    return answer.success;
  };
  assert.ok(valid(day, { charts }));
  for (const scope of [
    day,
    cash,
    trades,
    positions,
    { ...positions, windowRows },
  ]) {
    assert.ok(valid(scope));
    assert.equal(valid(scope, { draftId: randomUUID() }), false);
  }
  for (const scope of [cash, trades, positions]) {
    assert.equal(valid(scope, { charts }), false);
  }
  for (const patch of [
    { view: "summary" },
    { view: "trades" },
    { view: "positions" },
    { position },
    { choices: ["#1-1"] },
    { windowRows: { ...windowRows, date: conflict.date } },
  ]) {
    assert.equal(valid({ ...day, ...patch }), false);
  }
});
