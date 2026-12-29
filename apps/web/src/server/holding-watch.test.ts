import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { HoldingAlert, HoldingInbox, WatchStatus } from "@milo/contracts";
import {
  sourceTime,
  watchAction,
  watchDraft,
  watchSummary,
} from "../components/assistant-ui/holding-watch-ui";
import {
  loadHoldingInbox,
  markHoldingRead,
  PeriodicRequestError,
  saveHoldingWatch,
} from "../components/assistant-ui/periodic-api";
import { inboxDelay } from "../components/assistant-ui/periodic-ui";

const empty: WatchStatus = {
  enabled: false,
  revision: null,
  last: null,
  through: null,
  pending: false,
  unread: 0,
};
const active = { ...empty, enabled: true, revision: randomUUID() };
const input = { expectedRevision: null, enabled: true, confirm: true } as const;
const inbox: HoldingInbox = { watch: empty, items: [], before: null };
const alert: HoldingAlert = {
  id: randomUUID(),
  readAt: null,
  source: "ths",
  previous: "2026-01-05T09:00:00.000Z",
  current: "2026-01-06T09:00:00.000Z",
  result: {
    check: {
      status: "compared",
      compared: 1,
      changes: 1,
      crossings: 0,
      limit: "none",
      skipped: 0,
    },
    changes: [
      {
        account: 1,
        symbol: "X",
        currency: null,
        name: "样例",
        before: "3",
        after: "4",
        from: "2026-01-05",
        to: "2026-01-06",
      },
    ],
    crossings: [],
  },
};
const { signal } = new AbortController();
test("direct commands prepare a confirmation, a general question or mixed instruction never saves", async (t) => {
  const replies = [inbox, active, { ...inbox, watch: active }];
  const log: string[] = [];
  t.mock.method(globalThis, "fetch", (_url: string, init: RequestInit) => {
    log.push(init.method ?? "");
    return Promise.resolve(Response.json(replies.shift()));
  });
  const opened = await watchAction(
    { kind: "load", command: "请开启持仓变化提醒", stack: [] },
    signal
  );
  assert.deepEqual(log, ["GET"]);
  assert.equal(opened.confirm, true);
  for (const q of [
    "开启持仓变化提醒吗？",
    "持仓提醒",
    "每月持仓变化提醒",
    "关掉日报并开启持仓变化提醒",
  ]) {
    assert.ok(!(watchDraft(q, false) || watchDraft(q, true)));
  }
  assert.ok(watchDraft("关闭我的仓位提醒", true));
  const saved = await watchAction({ kind: "save", watch: empty }, signal);
  assert.deepEqual(log, ["GET", "PUT", "GET"]);
  assert.equal(saved.confirm, false);
  assert.ok(saved.inbox.watch.enabled);
  assert.equal(watchSummary(saved.inbox.watch), "等待首次导入");
  assert.equal(
    inboxDelay({
      plans: [],
      items: [],
      before: null,
      unread: 0,
      watch: { ...active, pending: true },
    }),
    5000
  );
});
test("a stale or unrelated setting receipt, edited alert or repeated page cursor fails closed", async (t) => {
  const read = { ...alert, readAt: "2026-01-07T09:00:00.000Z" };
  const watch = { ...active, through: alert.current, unread: 1 };
  const page = { ...inbox, watch, items: [alert], before: alert.id };
  const outputs = [
    empty,
    { ...read, source: "csv" },
    page,
    read,
    {
      ...page,
      watch: { ...watch, unread: 0 },
      items: [read],
    },
  ];
  t.mock.method(globalThis, "fetch", () =>
    Promise.resolve(Response.json(outputs.shift()))
  );
  await assert.rejects(saveHoldingWatch(input, signal), PeriodicRequestError);
  await assert.rejects(markHoldingRead(alert, signal), PeriodicRequestError);
  await assert.rejects(
    loadHoldingInbox(alert.id, signal),
    PeriodicRequestError
  );
  const result = await watchAction(
    { kind: "read", item: alert, stack: [] },
    signal
  );
  assert.equal(result.inbox.watch.unread, 0);
  assert.deepEqual(result.inbox.items, [read]);
});
test("holding updates preserve date precision and distinct intraminute times", () => {
  assert.equal(sourceTime("2026-04-01"), "2026-04-01");
  assert.ok(sourceTime("2026-04-01T00:20:04.006Z").endsWith("08:20:04.006"));
  assert.ok(sourceTime("2026-04-01T00:20:06Z").endsWith("08:20:06"));
});
