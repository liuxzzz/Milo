import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import {
  type ConversationTurn,
  type PeriodicEdition,
  type PeriodicInbox,
  type PeriodicPlan,
  periodicEditionSchema,
} from "@milo/contracts";
import { isPeriodicRequest } from "@milo/domain";
import { welcomeReport } from "../components/assistant-ui/history-ui";
import {
  loadPeriodicInbox,
  loadPeriodicUnread,
  markPeriodicRead,
  PeriodicRequestError,
  savePeriodicPlan,
} from "../components/assistant-ui/periodic-api";
import {
  applyRead,
  commandDraft,
  followUp,
  inboxDelay,
  periodicTime,
  planChanged,
  planDraft,
  planDue,
  planLabels,
  reviewTopics,
  schedules,
  updatePlan,
  watchPeriodicInbox,
} from "../components/assistant-ui/periodic-ui";
import { chatPayload } from "../lib/chat-context";

const base = "/api/periodic-reviews";
const secret = "sensitive-local-text";
const uncertain = /无法确认更新结果/u;
const stale = /载入最新版/u;
const now = "2026-12-07T01:00:00.000Z";
const weekly: PeriodicPlan = {
  cadence: "weekly",
  enabled: true,
  alertMode: "deviations",
  revision: randomUUID(),
  nextDueAt: now,
};
const monthly: PeriodicPlan = {
  cadence: "monthly",
  enabled: false,
  alertMode: "all",
  revision: randomUUID(),
  nextDueAt: null,
};
const plans = [weekly, monthly];
const daily: PeriodicPlan = {
  ...weekly,
  cadence: "daily",
  revision: randomUUID(),
};
const missing: PeriodicEdition = {
  id: randomUUID(),
  revision: randomUUID(),
  cadence: "weekly",
  start: "2026-11-30",
  end: "2026-12-06",
  createdAt: now,
  updatedAt: now,
  alert: true,
  readAt: null,
  body: { kind: "missing", months: ["2026-11"] },
};
const report = periodicEditionSchema.parse({
  ...missing,
  id: randomUUID(),
  revision: randomUUID(),
  alert: false,
  body: {
    kind: "ready",
    report: {
      accounts: [
        {
          number: 1,
          kind: "stock",
          currency: "CNY",
          days: 2,
          profit: "123.00",
          reconciled: true,
          difference: "0.00",
          gain: null,
          loss: null,
          note: secret,
        },
      ],
      habits: null,
      profileRevision: null,
      warnings: [],
      sources: ["2026-11-30", "2026-12-06"].map((through) => ({
        month: through.slice(0, 7),
        through,
        importedAt: now,
        revision: randomUUID(),
      })),
    },
  },
});
const inbox: PeriodicInbox = {
  plans,
  items: [report, missing],
  before: missing.id,
  unread: 1,
};
const readyPage: PeriodicInbox = {
  plans: [{ ...weekly, nextDueAt: "2026-12-14T01:00:00.000Z" }, monthly],
  items: [report],
  before: null,
  unread: 0,
};

test("due schedules and incomplete editions use short inbox polling without implying a published report", () => {
  const due = Date.parse(now);
  assert.equal(planDue(weekly, due - 1), false);
  assert.equal(planDue(weekly, due), true);
  assert.equal(planDue(monthly, due), false);
  assert.equal(inboxDelay(readyPage, due), 60_000);
  assert.equal(inboxDelay({ ...readyPage, plans }, due), 5000);
  assert.equal(inboxDelay({ ...readyPage, items: [missing] }, due), 5000);
});

function fixture(t: TestContext) {
  const calls: { path: unknown; init: RequestInit }[] = [];
  const replies: (() => Response)[] = [];
  const send = (body: unknown, status = 200) =>
    replies.push(() => Response.json(body, { status }));
  t.mock.method(globalThis, "fetch", (path: unknown, init: RequestInit) => {
    calls.push({ path, init });
    const next = replies.shift();
    if (!next) {
      throw new Error("unplanned request");
    }
    return Promise.resolve(next());
  });
  const controller = new AbortController();
  return { calls, send, replies, controller, signal: controller.signal };
}

function safe(cause: unknown) {
  assert.ok(cause instanceof PeriodicRequestError);
  assert.ok(!cause.message.includes(secret));
  assert.equal(cause.cause, undefined);
  return true;
}

test("a soft polling failure retries the last interval, then settles once the report arrives", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse(now) });
  const { send, calls } = fixture(t);
  const visibility = Object.assign(new EventTarget(), { hidden: false });
  const pages: (PeriodicInbox | null)[] = [];
  const stop = watchPeriodicInbox(
    inbox,
    (page) => pages.push(page),
    visibility
  );
  t.after(stop);
  send({ error: secret }, 503);
  send(readyPage);
  send(readyPage);
  t.mock.timers.tick(4999);
  assert.equal(calls.length, 0);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.deepEqual(pages, [null]);
  t.mock.timers.tick(5000);
  await setImmediate();
  assert.deepEqual(pages, [null, readyPage]);
  t.mock.timers.tick(59_999);
  assert.equal(calls.length, 2);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.equal(calls.length, 3);
  for (const { path, init } of calls) {
    assert.equal(path, base);
    assert.equal(init.method, "GET");
  }
});

test("hidden and stopped inbox watchers cancel in-flight reads and ignore late results", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const visibility = Object.assign(new EventTarget(), { hidden: true });
  const pending: {
    signal: AbortSignal;
    finish: (response: Response) => void;
  }[] = [];
  const pages: (PeriodicInbox | null)[] = [];
  t.mock.method(globalThis, "fetch", (_path: unknown, init: RequestInit) => {
    const { signal } = init;
    assert.ok(signal);
    return new Promise<Response>((finish) => pending.push({ signal, finish }));
  });
  const stop = watchPeriodicInbox(
    inbox,
    (page) => pages.push(page),
    visibility
  );
  const show = (hidden: boolean) => {
    visibility.hidden = hidden;
    visibility.dispatchEvent(new Event("visibilitychange"));
  };
  t.mock.timers.tick(60_000);
  assert.equal(pending.length, 0);
  show(false);
  t.mock.timers.tick(5000);
  assert.equal(pending.length, 1);
  show(true);
  show(false);
  const [first, second] = pending;
  assert.ok(first && second);
  assert.ok(first.signal.aborted);
  second.finish(Response.json(readyPage));
  first.finish(Response.json(inbox));
  await setImmediate();
  assert.deepEqual(pages, [readyPage]);
  t.mock.timers.tick(60_000);
  const [, , third] = pending;
  assert.ok(third);
  stop();
  assert.ok(third.signal.aborted);
  third.finish(Response.json(inbox));
  show(true);
  show(false);
  t.mock.timers.tick(60_000);
  await setImmediate();
  assert.equal(pending.length, 3);
  assert.deepEqual(pages, [readyPage]);
});

test("each cadence begins disabled and only an explicit single-plan request prefills a confirmation", () => {
  for (const [command, cadence] of [
    ["每日复盘", "daily"],
    ["每周复盘", "weekly"],
    ["每月复盘", "monthly"],
  ] as const) {
    assert.ok(isPeriodicRequest(command));
    assert.equal(planLabels[cadence], command);
    const initial = planDraft(cadence, []);
    assert.deepEqual(initial, {
      cadence,
      enabled: false,
      expectedRevision: null,
      alertMode: "all",
    });
    assert.equal(planChanged(initial, []), false);
    const draft = commandDraft(command, []);
    assert.deepEqual(draft, { ...initial, enabled: true });
    assert.ok(planChanged(draft, []));
  }
  const stop = commandDraft("请关闭每周复盘提醒", plans);
  assert.deepEqual(stop, {
    cadence: "weekly",
    expectedRevision: weekly.revision,
    enabled: false,
    alertMode: "deviations",
  });
  assert.equal(planChanged(stop, [monthly]), false);
  assert.equal(planChanged(stop, plans), true);
  assert.equal(weekly.enabled, true);
  const mode = commandDraft("开启每月复盘，只提醒原则偏差", plans);
  assert.deepEqual(mode, {
    cadence: "monthly",
    expectedRevision: monthly.revision,
    enabled: true,
    alertMode: "deviations",
  });
  assert.equal(commandDraft("每周复盘", plans)?.alertMode, "deviations");
  for (const command of [
    "",
    "定期复盘",
    "查看每月复盘",
    "每周复盘吗？",
    "不要开启每周复盘",
    "每周复盘\n每月复盘",
    "关闭每周复盘并开启每月复盘",
    "取消每周复盘，仅原则偏差",
    "日报收件箱",
    "12月6日的日报",
    "要开启每日复盘吗？",
    "不要开启每日复盘",
    "关闭每日复盘，仅原则偏差",
    "开启每日复盘和每月复盘",
    "开启每日复盘\n取消每周复盘",
  ]) {
    assert.equal(commandDraft(command, plans), null);
  }
  assert.ok(periodicTime(now).includes("09:00"));
});

test("daily commands prepare one local confirmation and never change a weekly or monthly plan", async (t) => {
  const { send, calls, signal } = fixture(t);
  for (const text of [
    "开启每日复盘，仅原则偏差",
    "请开启日度复盘，只提醒原则偏差",
    "订阅日报，仅提醒原则偏差",
    "请帮我日报提醒，仅原则偏差",
  ]) {
    assert.ok(isPeriodicRequest(text), text);
    const draft = commandDraft(text, plans);
    assert.deepEqual(draft, {
      cadence: "daily",
      expectedRevision: null,
      enabled: true,
      alertMode: "deviations",
    });
    assert.ok(planChanged(draft, plans));
    assert.equal(planChanged(draft, [...plans, daily]), false);
  }
  assert.ok(
    schedules.daily.includes("09:00") &&
      schedules.daily.includes("前一个自然日")
  );
  assert.ok(
    schedules.daily.includes("周末") && schedules.daily.includes("不按零计算")
  );
  assert.equal(calls.length, 0);
  const start = commandDraft("开启每日复盘，仅原则偏差", plans);
  assert.ok(start);
  send(daily);
  const saved = updatePlan(inbox, await savePeriodicPlan(start, signal));
  assert.deepEqual(saved.plans, [weekly, monthly, daily]);
  assert.equal(calls.length, 1);
  send(saved);
  assert.deepEqual(await loadPeriodicInbox(null, signal), saved);
  const text = "关闭每天复盘";
  assert.ok(isPeriodicRequest(text));
  const stop = commandDraft(text, saved.plans);
  assert.deepEqual(stop, {
    cadence: "daily",
    expectedRevision: daily.revision,
    enabled: false,
    alertMode: "deviations",
  });
  assert.ok(planChanged(stop, saved.plans));
  assert.equal(calls.length, 2);
  const disabled = {
    ...daily,
    enabled: false,
    revision: randomUUID(),
    nextDueAt: null,
  };
  send(disabled);
  const next = updatePlan(saved, await savePeriodicPlan(stop, signal));
  assert.deepEqual(next, { ...inbox, plans: [weekly, monthly, disabled] });
  assert.deepEqual(
    calls.map(({ init }) => init.method),
    ["PUT", "GET", "PUT"]
  );
});

test("one-off dates, trading rules and company tracking stay outside the reminder dialog", () => {
  for (const question of [
    "请复盘昨天的交易",
    "12月6日报告发布了吗",
    "2026-12-06的收益归因",
    "上周每天交易了几次",
    "每天交易不超过3笔",
    "每天跟踪中芯国际财报",
  ]) {
    assert.equal(isPeriodicRequest(question), false, question);
    assert.equal(commandDraft(question, plans), null, question);
  }
});

test("follow-ups use only the allowed question, original period and closing month's directory", () => {
  for (const topic of reviewTopics) {
    assert.deepEqual(followUp(report, topic), {
      month: "2026-12",
      question: `2026-11-30到2026-12-06的${topic}`,
    });
    assert.equal(followUp(missing, topic), null);
  }
  for (const topic of ["收益归因\n附加问题", secret, "持仓", ""]) {
    assert.equal(followUp(report, topic), null);
  }
});

test("a daily shortcut uses its original date once and clears old account, security and period filters", () => {
  const date = "2025-11-30";
  const month = "2025-11";
  const pending = periodicEditionSchema.parse({
    ...missing,
    cadence: "daily",
    start: date,
    end: date,
    body: { kind: "missing", months: [month] },
  });
  assert.ok(report.body.kind === "ready");
  const digest = report.body.report;
  const complete = periodicEditionSchema.parse({
    ...pending,
    revision: randomUUID(),
    alert: false,
    body: {
      kind: "ready",
      report: {
        ...digest,
        sources: [
          { month, through: date, importedAt: now, revision: randomUUID() },
        ],
        accounts: digest.accounts.map((account) => ({
          ...account,
          days: 0,
          profit: null,
          difference: null,
          reconciled: false,
        })),
      },
    },
  });
  const previous: ConversationTurn = {
    id: randomUUID(),
    historyMonth: month,
    local: true,
    question: "上周账户2的000001",
    answer: "已筛选",
    review: {
      kind: "ths",
      month,
      account: 2,
      symbol: "000001",
      revision: randomUUID(),
      view: "contribution",
      period: {
        start: "2025-11-10",
        end: "2025-11-16",
        versions: [randomUUID()],
      },
    },
  };
  for (const topic of reviewTopics) {
    assert.equal(followUp(pending, topic), null);
    const follow = followUp(complete, topic);
    assert.deepEqual(follow, { month, question: `${date}的${topic}` });
    const entry = welcomeReport(follow.month, follow.question);
    assert.ok(entry?.kind === "review");
    const turn = { ...entry.request, id: randomUUID() };
    assert.deepEqual(JSON.parse(chatPayload([previous, turn]).body), {
      local: true,
      historyMonth: month,
      messages: [{ role: "user", content: `全部账户，${date}的${topic}` }],
    });
    const normal = { ...turn, question: follow.question };
    assert.deepEqual(
      JSON.parse(chatPayload([previous, normal]).body).review,
      previous.review
    );
  }
});

test("badge polling accepts only a count and never requests report bodies", async (t) => {
  const { send, signal, calls } = fixture(t);
  send({ unread: 0 });
  assert.equal(await loadPeriodicUnread(signal), 0);
  await Promise.all(
    [
      { unread: -1 },
      { unread: 1.1 },
      { unread: "1" },
      { unread: 1, items: [report] },
    ].map((body) => {
      send(body);
      return assert.rejects(loadPeriodicUnread(signal), safe);
    })
  );
  assert.equal(calls.length, 5);
  for (const { path, init } of calls) {
    assert.equal(path, `${base}/unread`);
    assert.equal(init.cache, "no-store");
    assert.equal(init.redirect, "error");
    assert.equal(init.method, "GET");
    assert.equal(init.body, undefined);
  }
});

test("paging validates the cursor, local source coverage and page identities", async (t) => {
  const { send, calls, signal } = fixture(t);
  send(inbox);
  assert.deepEqual(await loadPeriodicInbox(null, signal), inbox);
  const older = { ...inbox, before: null, items: [] };
  send(older);
  assert.deepEqual(await loadPeriodicInbox(inbox.before, signal), older);
  assert.deepEqual(
    calls.map((call) => call.path),
    [base, `${base}?before=${missing.id}`]
  );
  await assert.rejects(loadPeriodicInbox("?invalid", signal), safe);
  assert.equal(calls.length, 2);
  send(inbox);
  await assert.rejects(loadPeriodicInbox(inbox.before, signal), safe);
  await Promise.all(
    [
      { ...inbox, plans: [weekly, weekly] },
      { ...inbox, items: [missing, missing] },
      { ...inbox, before: randomUUID() },
      {
        ...inbox,
        items: [{ ...missing, body: { kind: "missing", months: ["2025-01"] } }],
      },
      { ...inbox, items: [{ ...report, start: "2026-11-29" }, missing] },
    ].map((page) => {
      send(page);
      return assert.rejects(loadPeriodicInbox(null, signal), safe);
    })
  );
});

test("a plan save touches one cadence and requires matching settings and a fresh version", async (t) => {
  const { send, calls, signal } = fixture(t);
  const draft = commandDraft("关闭每周复盘", plans);
  assert.ok(draft);
  const disabled = {
    ...weekly,
    enabled: false,
    nextDueAt: null,
    revision: randomUUID(),
  };
  send(disabled);
  const saved = await savePeriodicPlan(draft, signal);
  assert.deepEqual(updatePlan(inbox, saved), {
    ...inbox,
    plans: [monthly, disabled],
  });
  const [call] = calls;
  assert.ok(call);
  assert.equal(call.path, base);
  assert.equal(call.init.method, "PUT");
  assert.deepEqual(JSON.parse(String(call.init.body)), draft);
  await Promise.all(
    [
      { ...disabled, revision: weekly.revision },
      { ...disabled, cadence: "monthly" },
      { ...disabled, alertMode: "all" },
      { ...weekly, revision: randomUUID() },
      { ...disabled, nextDueAt: now },
    ].map((body) => {
      send(body);
      return assert.rejects(savePeriodicPlan(draft, signal), uncertain);
    })
  );
});

test("marking a report read sends only its identity and revision and decrements alerted unread items once", async (t) => {
  const { send, calls, signal } = fixture(t);
  await Promise.all(
    inbox.items.map(async (item, index) => {
      const result = { ...item, readAt: now };
      send(result);
      const receipt = await markPeriodicRead(item, signal);
      const next = applyRead(inbox, receipt);
      assert.equal(next.unread, item.alert ? 0 : 1);
      assert.equal(applyRead(next, receipt), next);
      assert.equal(
        applyRead(inbox, { ...receipt, revision: randomUUID() }),
        inbox
      );
      const call = calls[index];
      assert.ok(call);
      assert.equal(call.path, base);
      assert.equal(call.init.method, "PATCH");
      assert.deepEqual(JSON.parse(String(call.init.body)), {
        id: item.id,
        revision: item.revision,
      });
      await assert.rejects(markPeriodicRead(receipt, signal), safe);
    })
  );
  assert.equal(calls.length, 2);
  await Promise.all(
    [
      missing,
      { ...missing, readAt: now, id: randomUUID() },
      { ...missing, readAt: now, revision: randomUUID() },
      { ...missing, readAt: now, body: report.body },
    ].map((mismatch) => {
      send(mismatch);
      return assert.rejects(markPeriodicRead(missing, signal), uncertain);
    })
  );
});

test("conflicts, session loss and ambiguous write results do not leak payloads or retry mutations", async (t) => {
  const { send, calls, replies, signal, controller } = fixture(t);
  const draft = commandDraft("开启每月复盘", plans);
  assert.ok(draft);
  send({ detail: secret }, 409);
  await assert.rejects(savePeriodicPlan(draft, signal), stale);
  await Promise.all(
    [401, 403, 500].map((status) => {
      send({ detail: secret }, status);
      return assert.rejects(markPeriodicRead(report, signal), safe);
    })
  );
  replies.push(
    () => {
      throw new Error(secret);
    },
    () => new Response(secret)
  );
  await assert.rejects(markPeriodicRead(report, signal), safe);
  await assert.rejects(savePeriodicPlan(draft, signal), safe);
  replies.push(() => {
    controller.abort(new DOMException(secret, "TimeoutError"));
    return Response.json({ ...report, readAt: now });
  });
  await assert.rejects(markPeriodicRead(report, signal), uncertain);
  await assert.rejects(savePeriodicPlan(draft, signal), safe);
  assert.equal(calls.length, 7);
});
