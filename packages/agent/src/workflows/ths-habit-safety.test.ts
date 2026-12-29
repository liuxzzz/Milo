import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type ChatResponse,
  chatRequestSchema,
  chatResponseSchema,
  conversationTurnSchema,
  habitPageSize,
  type InvestmentProfileSnapshot,
  type StoredThsMonth,
  type ThsHistoryAccount,
  thsMonthSchema,
} from "@milo/contracts";
import { localReview } from "./local-review.js";

const today = "2026-12-20";
const profile: InvestmentProfileSnapshot = {
  profile: {
    horizon: "private-horizon",
    criteria: "每日交易不超过3笔\nprivate-criterion\n同一证券同日不双向交易",
  },
  revision: randomUUID(),
};
const never = () => assert.fail("Habit review called an unrelated tool");
const leaked =
  /private-|owner-code|历史户名|本月户名|sk-fixture|demo-password|api-key/iu;
const details = /305\.25|6981\.43|单价|入账日 2026-|备注　|月报 #\d+-\d+/u;
const stockId = "manual_id:owner-code";

function book(
  existing: boolean,
  rows: ThsHistoryAccount["transactions"]
): ThsHistoryAccount {
  return {
    externalId: stockId,
    name: existing ? "本月户名" : "历史户名",
    kind: "stock",
    currency: "CNY",
    sourceAsOf: null,
    transactions: rows,
    cleared: [],
    daily: [],
    cash: null,
    profit: null,
  };
}

function trade(date: string): ThsHistoryAccount["transactions"][number] {
  return {
    date,
    symbol: "000121",
    name: "测试证券",
    operation: "买入",
    quantity: "100",
    price: "10",
    amount: "6981.43",
    fee: "305.25",
    cost: "9076.14",
    note: "sk-fixture-private-credential",
  };
}

function month(
  through: string,
  ...accounts: ThsHistoryAccount[]
): StoredThsMonth {
  return {
    ...thsMonthSchema.parse({ month: through.slice(0, 7), through, accounts }),
    revision: randomUUID(),
    importedAt: `${through}T00:00:00.123Z`,
  };
}

const main = book(true, [
  ...Array.from({ length: habitPageSize + 1 }, (_, i) => ({
    ...trade("2026-12-01"),
    operation: i % 2 ? "卖出" : "买入",
    symbol: "owner-code",
    name: "本月户名",
    note: i === 1 ? "api-key demo-password" : "sk-fixture-private-credential",
  })),
  ...Array.from({ length: habitPageSize }, (_, i) =>
    trade(`2026-12-${String(i + 2).padStart(2, "0")}`)
  ),
]);
const other = {
  ...book(true, [trade("2026-12-09")]),
  name: "另一个账户",
  externalId: "manual_id:private-other",
};
const december = month(today, main, other);
const november = month(
  "2026-11-30",
  { ...other, transactions: [] },
  book(false, [
    {
      ...trade("2026-11-03"),
      symbol: "owner-code",
      name: "本月户名",
      note: "历史户名",
    },
  ])
);
const mode = { historyMonth: december.month, local: true };

function turn({ text, ...fields }: ChatResponse, question = "操作习惯") {
  return { ...mode, id: randomUUID(), answer: text, question, ...fields };
}

async function ask(
  content: string,
  prior?: ChatResponse,
  options: {
    months?: StoredThsMonth[];
    preferences?: InvestmentProfileSnapshot;
    noProfile?: boolean;
  } = {}
) {
  const months = options.months ?? [november, december];
  const request = chatRequestSchema.parse({
    ...mode,
    review: prior?.review,
    messages: [{ role: "user", content }],
  });
  const result = chatResponseSchema.parse(
    await localReview(
      request,
      {
        journal: never,
        snapshots: never,
        positionSnapshots: never,
        plan: never,
        history: async (key) =>
          months.find((item) => item.month === key) ?? null,
        historyRange: async (first, last) =>
          months.filter((item) => item.month >= first && item.month <= last),
        profile: options.noProfile
          ? never
          : async () => options.preferences ?? profile,
      },
      new AbortController().signal,
      today
    )
  );
  assert.doesNotMatch(JSON.stringify(result), leaked);
  conversationTurnSchema.parse(turn(result, content));
  return result;
}

function report(response: ChatResponse) {
  assert.ok(
    response.review?.kind === "habits" && response.habits,
    response.text
  );
  return { scope: response.review, card: response.habits };
}
function noDetail(response: ChatResponse) {
  assert.equal(response.habits?.evidence?.selected, undefined, response.text);
  assert.doesNotMatch(response.text, details);
}

test("scope and saved habit cards cannot cross modes, months or evidence pages", async () => {
  const first = await ask("账户1操作习惯");
  const opened = await ask("G1", first);
  const { scope, card } = report(opened);
  const e = card.evidence;
  assert.ok(e);
  const request = {
    ...mode,
    review: scope,
    messages: [{ role: "user", content: "E1" }],
  };
  for (const patch of [
    { local: undefined },
    { historyMonth: undefined },
    { historyMonth: november.month },
    { allocation: true },
    { holdingsOnly: true },
    { draftId: randomUUID() },
    { filing: { mandateId: randomUUID(), accession: "0000123456-26-000001" } },
  ]) {
    assert.equal(
      chatRequestSchema.safeParse({ ...request, ...patch }).success,
      false
    );
    assert.equal(
      conversationTurnSchema.safeParse({ ...turn(opened), ...patch }).success,
      false
    );
  }
  for (const patch of [
    { answer: null },
    { confirmingDraftId: randomUUID() },
    { announcement: true },
  ]) {
    assert.equal(
      conversationTurnSchema.safeParse({ ...turn(opened), ...patch }).success,
      false
    );
  }
  for (const invalid of [
    { ...scope, rules: ["每日交易不超过1笔"] },
    { ...scope, offset: 1 },
    { ...scope, period: { ...scope.period, versions: [] } },
    { ...scope, period: { ...scope.period, versions: [randomUUID()] } },
    { ...scope, period: { ...scope.period, start: "2026-11-01" } },
    { ...scope, evidence: { ...scope.evidence, group: habitPageSize + 1 } },
    { ...scope, evidence: { ...scope.evidence, selected: habitPageSize + 1 } },
  ]) {
    assert.equal(
      chatRequestSchema.safeParse({ ...request, review: invalid }).success,
      false
    );
  }
  for (const patch of [
    { review: undefined },
    { habits: undefined },
    { draftId: randomUUID() },
    { review: { ...scope, profileRevision: null } },
    { review: { ...scope, account: 2 } },
    { review: { ...scope, period: { ...scope.period, end: "2026-12-18" } } },
    { review: { ...scope, view: "both" } },
    { review: { ...scope, evidence: { ...scope.evidence, selected: 1 } } },
    { habits: { ...card, buys: card.buys + 1 } },
    { habits: { ...card, deviationCount: card.bothCount + 1 } },
    {
      habits: {
        ...card,
        groups: card.groups.map((g, i) =>
          i === 0 ? { ...g, breaches: [1] } : g
        ),
      },
    },
    { habits: { ...card, offset: habitPageSize } },
    { habits: { ...card, groups: card.groups.slice(1) } },
    {
      habits: {
        ...card,
        evidence: {
          ...e,
          rows: e.rows.map((row) => ({ ...row, entry: 1 })),
        },
      },
    },
    ...[
      { date: "2026-11-30" },
      { account: 2 },
      { sourceAccount: 2 },
      { entry: 0 },
      { number: 2 },
      { note: "private-note" },
    ].map((update) => ({
      habits: {
        ...card,
        evidence: {
          ...e,
          rows: e.rows.map((row, i) => (i === 0 ? { ...row, ...update } : row)),
        },
      },
    })),
  ]) {
    assert.equal(
      chatResponseSchema.safeParse({ ...opened, ...patch }).success,
      false
    );
    assert.equal(
      conversationTurnSchema.safeParse({ ...turn(opened), ...patch }).success,
      false
    );
  }
});

test("ambiguous or unsupported filters cannot silently expand to every account or date", async () => {
  const queries = [
    "账户1和账户2的交易习惯",
    "账户1和全部账户的操作习惯",
    "账户0的操作习惯",
    "账户9的操作习惯",
    "这个账户的交易习惯",
    "该账户的交易习惯",
    "只看基金交易习惯",
    "只看000121的交易频率",
    "交易习惯只看买入",
    "11月和12月的交易习惯",
    "所选月和最近三个月的交易习惯",
    "最近三个交易日的操作习惯",
    "账户1的操作习惯和账户2对比",
    "同日先买后卖的交易习惯",
    "为什么我交易频繁",
  ];
  const answers = await Promise.all(queries.map((q) => ask(q)));
  assert.deepEqual(
    queries.filter((_, i) => answers[i]?.habits),
    []
  );
  for (const reply of answers) {
    noDetail(reply);
  }
});

test("an account reference cannot override or widen a previous filter when another account is also requested", async () => {
  const first = await ask("账户1操作习惯");
  assert.equal(report(first).scope.account, 1);
  const queries = [
    "该账户和全部账户的操作习惯",
    "这个账户与所有账号的交易频率",
    "该账户和账户2的交易习惯",
  ];
  const answers = await Promise.all(queries.map((q) => ask(q, first)));
  assert.deepEqual(
    queries.filter((_, i) => answers[i]?.habits),
    []
  );
  const same = await ask("该账户的操作习惯", first);
  assert.equal(report(same).scope.account, 1);
});

test("an unrelated ledger question leaves the habit scope, and a missing month never consults a journal or model", async () => {
  const first = await ask("操作习惯");
  const ordinary = await ask("账户2的交易流水", first, { noProfile: true });
  assert.equal(ordinary.habits, undefined);
  assert.ok(
    ordinary.review?.kind === "ths" && ordinary.review.account === 2,
    ordinary.text
  );
  const response = chatResponseSchema.parse(
    await localReview(
      chatRequestSchema.parse({
        local: true,
        allocation: true,
        messages: [{ role: "user", content: "操作习惯" }],
      }),
      {
        journal: never,
        snapshots: never,
        history: never,
        historyRange: never,
        profile: never,
        plan: never,
      },
      new AbortController().signal,
      today
    )
  );
  assert.equal(response.habits, undefined);
  assert.ok(response.text.includes("月份"));
  const missing = await ask("交易习惯", first, { months: [], noProfile: true });
  assert.equal(missing.habits, undefined);
});

test("missing or incomplete history and future dates cannot become a partial or all-time report", async () => {
  const question = "最近两个月的交易习惯";
  const first = await ask("账户1操作习惯");
  const responses = await Promise.all([
    ask(question, first, { months: [december], noProfile: true }),
    ask(question, undefined, {
      months: [{ ...november, through: "2026-11-29" }, december],
      noProfile: true,
    }),
    ask("2026-12-23的交易习惯", undefined, { noProfile: true }),
  ]);
  for (const response of responses) {
    assert.equal(response.habits, undefined, response.text);
    assert.equal(response.review, undefined);
    noDetail(response);
  }
});

test("changed directory, historical month, profile or stored counts invalidate a previous selection", async () => {
  const first = await ask("最近两个月的操作习惯");
  const opened = await ask("G1", first);
  const { scope } = report(opened);
  assert.deepEqual(scope.period.versions, [
    november.revision,
    december.revision,
  ]);
  const stale = await Promise.all([
    ask("E1", opened, {
      months: [november, { ...december, revision: randomUUID() }],
    }),
    ask("E1", opened, {
      months: [{ ...november, revision: randomUUID() }, december],
    }),
    ask("E1", opened, { months: [december] }),
    ask("E1", opened, { preferences: { ...profile, revision: randomUUID() } }),
    ask("E1", opened, { preferences: { profile: null, revision: null } }),
    ask("E1", { ...opened, review: { ...scope, count: scope.count + 1 } }),
  ]);
  for (const response of stale) {
    assert.equal(response.habits, undefined, response.text);
    assert.equal(response.review, undefined);
    noDetail(response);
  }
});

test("only G and E numbers on their visible pages can open records", async () => {
  const first = await ask("操作习惯");
  const next = await ask("下一页", first);
  assert.equal(report(next).scope.offset, habitPageSize);
  const group = await ask("G1", first);
  const more = await ask("下一页", group);
  assert.equal(report(more).scope.evidence?.offset, habitPageSize);
  const offPage = `${habitPageSize + 1}`;
  for (const response of await Promise.all([
    ask("G1"),
    ask("E1"),
    ask("E1", first),
    ask(`G${offPage}`, first),
    ask("G1", next),
    ask("G0", first),
    ask("G1和G2", first),
  ])) {
    assert.equal(response.habits?.evidence, undefined, response.text);
    noDetail(response);
  }
  for (const response of await Promise.all([
    ask("E1", more),
    ask(`E${offPage}`, group),
    ask("E0", group),
    ask("E1和E2", group),
  ])) {
    noDetail(response);
  }
  const selected = await ask(`E${offPage}`, more);
  assert.equal(report(selected).scope.evidence?.selected, habitPageSize + 1);
  assert.match(selected.text, details);
  const rejected = await Promise.all([
    ask("G999", selected),
    ask("E999", selected),
    ask("E1", selected),
  ]);
  for (const response of rejected) {
    noDetail(response);
  }
});

test("titles, evidence and notes mask identifiers, account names and credentials from all participating months", async () => {
  const first = await ask("同日双向交易");
  const opened = await ask("G1", first);
  const [one, two] = await Promise.all([ask("E1", opened), ask("E2", opened)]);
  for (const response of [first, opened, one, two]) {
    assert.ok(JSON.stringify(report(response)).includes("已隐藏"));
  }
  assert.ok(one.text.includes("305.25") && two.text.includes("已隐藏"));
  const prior = await ask("11月的操作习惯");
  const group = await ask("G1", prior);
  const item = await ask("E1", group);
  assert.equal(report(item).card.evidence?.rows[0]?.sourceAccount, 2);
  assert.ok(item.text.includes("已隐藏"));
});

test("style pages retain their month numbers, mask source identities and reject changed reports", async () => {
  const previous = Array.from({ length: 12 }, (_, i) => {
    const last = new Date(Date.UTC(2026, i, 0)).toISOString().slice(0, 10);
    const key = last.slice(0, 7);
    return month(
      last,
      { ...other, transactions: [] },
      book(false, [trade(last), trade(`${key}-01`)])
    );
  });
  const months = [...previous, december];
  const overview = await ask("分析一下我过去一年的交易风格", undefined, {
    months,
  });
  assert.equal(overview.habits?.view, "style", overview.text);
  assert.equal(overview.habits?.count, 13);
  assert.equal(overview.habits.groups.at(0)?.title, "2026-12");
  assert.equal(overview.habits.groups.at(-1)?.title, "2026-07");
  const next = await ask("下一页", overview, { months });
  const last = await ask("下一页", next, { months });
  assert.equal(last.habits?.groups[0]?.number, 13);
  assert.equal(last.habits.groups[0]?.title, "2025-12");
  assert.equal(last.habits.groups[0]?.buys, 1);
  noDetail(await ask("G1", last, { months }));
  const entries = await ask("G13", last, { months });
  assert.equal(entries.habits?.evidence?.rows[0]?.sourceAccount, 2);
  assert.equal(entries.habits?.evidence?.rows[0]?.account, 1);
  const note = await ask("E1的备注", entries, { months });
  assert.doesNotMatch(JSON.stringify(note), leaked);
  const back = await ask("返回操作习惯", note, { months });
  assert.deepEqual(back.habits, last.habits);
  const invalid = await ask("G13", last, {
    months: months.map((m, i) =>
      i === 4 ? { ...m, revision: randomUUID() } : m
    ),
  });
  assert.ok(invalid.text.includes("已更新"));
  assert.equal(invalid.habits, undefined);
  const modified = await ask("上一页", last, {
    months,
    preferences: { ...profile, revision: randomUUID() },
  });
  assert.ok(modified.text.includes("更新"));
  assert.equal(modified.habits, undefined);
});
