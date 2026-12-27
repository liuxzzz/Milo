import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { ChatResponse } from "@milo/contracts";
import { eq, inArray } from "drizzle-orm";
import {
  beginConversationReply,
  ConversationError,
  createConversation,
  createDatabase,
  deliverConversationFiling,
  finishConversationReply,
  readConversation,
} from "./index.js";
import {
  conversations,
  conversationTurns,
  mandateFindings,
  mandates,
} from "./schema.js";
import { migrateTestDatabase } from "./test-migrations.js";

const connectionString = process.env.MILO_TEST_DATABASE_URL;
test("independent conversations persist, reject stale sends and replay a completed request once", {
  skip: !connectionString,
}, async (t) => {
  assert.ok(connectionString);
  const database = createDatabase({ connectionString });
  const { db } = database;
  const a = randomUUID(),
    b = randomUUID();
  t.after(async () => {
    try {
      await db.delete(conversations).where(inArray(conversations.id, [a, b]));
    } finally {
      await database.close();
    }
  });
  await migrateTestDatabase(database);
  const legacy = { id: randomUUID(), question: "研究苹果", answer: "历史回答" };
  await createConversation(db, a, [legacy]);
  await createConversation(db, a, [legacy]);
  await createConversation(db, b);
  const input = {
    id: randomUUID(),
    question: "继续这个主题",
    after: legacy.id,
  };
  const first = await beginConversationReply(db, a, input);
  assert.ok(first.attempt);
  assert.deepEqual(
    first.turns.map((turn) => turn.question),
    [legacy.question, input.question]
  );
  await assert.rejects(beginConversationReply(db, a, input), ConversationError);
  const other = await beginConversationReply(db, b, {
    id: randomUUID(),
    question: "查看我的委托",
    after: null,
  });
  assert.ok(other.attempt && other.turns[0]);
  assert.equal(other.turns.length, 1);
  await finishConversationReply(db, b, other.attempt, other.turns[0], {
    text: "委托列表",
  });
  const pending = first.turns.at(-1);
  assert.ok(pending);
  await finishConversationReply(db, a, first.attempt, pending);
  const retry = await beginConversationReply(db, a, input);
  assert.ok(retry.attempt);
  await finishConversationReply(db, a, retry.attempt, pending, {
    text: "完成",
  });
  const duplicate = await beginConversationReply(db, a, input);
  assert.equal(duplicate.saved?.answer, "完成");
  await assert.rejects(beginConversationReply(db, b, input), ConversationError);
  await assert.rejects(
    beginConversationReply(db, a, { ...input, id: randomUUID() }),
    ConversationError
  );
  const restored = await readConversation(db, a);
  assert.equal(restored.conversation.title, "研究苹果");
  assert.deepEqual(
    restored.turns.map((turn) => turn.answer),
    ["历史回答", "完成"]
  );
  assert.equal(
    (await readConversation(db, b)).conversation.title,
    "查看我的委托"
  );
});

test("holdings replies preserve their mode and cannot inherit or confirm research drafts", {
  skip: !connectionString,
}, async (t) => {
  assert.ok(connectionString);
  const database = createDatabase({ connectionString });
  const { db } = database;
  const id = randomUUID();
  t.after(async () => {
    try {
      await db.delete(conversations).where(eq(conversations.id, id));
    } finally {
      await database.close();
    }
  });
  await migrateTestDatabase(database);
  const draftId = randomUUID();
  const filing = {
    mandateId: randomUUID(),
    accession: "smic-2026q3-47def3df22eaaa2b",
  };
  const localId = randomUUID();
  await createConversation(db, id, [
    {
      id: randomUUID(),
      question: "",
      answer: "委托公告",
      announcement: true,
      filing,
    },
    { id: randomUUID(), question: "记录研究判断", answer: "草稿", draftId },
    { id: localId, question: "复盘", answer: "本机回答", local: true },
  ]);
  const input = { id: randomUUID(), question: "持仓市值", after: localId };
  const holdings = { ...input, holdingsOnly: true as const };
  await assert.rejects(
    beginConversationReply(db, id, { ...holdings, local: true }),
    ConversationError
  );
  const started = await beginConversationReply(db, id, holdings);
  assert.ok(started.attempt);
  const pending = started.turns.at(-1);
  assert.ok(pending);
  assert.deepEqual(pending, {
    id: input.id,
    question: input.question,
    answer: null,
    holdingsOnly: true,
  });
  await finishConversationReply(db, id, started.attempt, pending, {
    text: "持仓回答",
    draftId: randomUUID(),
    charts: [],
    review: { kind: "portfolio", importedAt: "2026-10-23T08:45:00Z" },
  });
  const expected = { ...pending, answer: "持仓回答" };
  assert.deepEqual((await readConversation(db, id)).turns.at(-1), expected);
  assert.deepEqual(
    (await beginConversationReply(db, id, holdings)).saved,
    expected
  );
  await assert.rejects(
    beginConversationReply(db, id, input),
    ConversationError
  );
  await assert.rejects(
    beginConversationReply(db, id, { ...input, local: true }),
    ConversationError
  );
  const monthly = {
    id: randomUUID(),
    question: "月度流水",
    after: input.id,
    local: true as const,
    historyMonth: "2026-11",
  };
  const claim = await beginConversationReply(db, id, monthly);
  const pendingMonth = claim.turns?.at(-1);
  assert.ok(claim.attempt && pendingMonth);
  assert.equal(pendingMonth.historyMonth, monthly.historyMonth);
  await finishConversationReply(db, id, claim.attempt, pendingMonth, {
    text: "本月记录",
    review: {
      kind: "ths",
      month: monthly.historyMonth,
      view: "trades",
      revision: randomUUID(),
    },
  });
  const completed = (await beginConversationReply(db, id, monthly)).saved;
  assert.equal(completed?.review?.kind, "ths");
  await assert.rejects(
    beginConversationReply(db, id, { ...monthly, historyMonth: "2026-12" }),
    ConversationError
  );
  const research = await beginConversationReply(db, id, {
    id: randomUUID(),
    question: "确认研究草稿",
    after: monthly.id,
  });
  assert.ok(research.attempt);
  assert.equal(research.turns.at(-1)?.confirmingDraftId, draftId);
  assert.deepEqual(research.turns.at(-1)?.filing, filing);
});

const allocationScope = {
  importedAt: "2026-12-27T00:00:00.000Z",
  currency: "CNY",
  offset: 0,
};
const allocationReply = {
  text: "本机持仓分布",
  review: { ...allocationScope, kind: "allocation" },
  allocationChart: {
    ...allocationScope,
    accountCount: 1,
    currencies: ["CNY"],
    count: 1,
    total: "5",
    largestPercent: "100.00",
    topThreePercent: "100.00",
    items: [
      {
        rank: 1,
        fund: false,
        symbol: "A",
        name: null,
        quantity: "1",
        marketValue: "5",
        weightPercent: "100.00",
      },
    ],
  },
} satisfies ChatResponse;

test("local allocation retries persist one chart and reject reused IDs or cross-mode replies", {
  skip: !connectionString,
}, async (t) => {
  assert.ok(connectionString);
  const database = createDatabase({ connectionString });
  const { db } = database;
  const id = randomUUID();
  t.after(async () => {
    try {
      await db.delete(conversations).where(eq(conversations.id, id));
    } finally {
      await database.close();
    }
  });
  await migrateTestDatabase(database);
  const draftId = randomUUID();
  const research = {
    id: randomUUID(),
    question: "研究计划",
    answer: "草稿",
    draftId,
  };
  await createConversation(db, id, [research]);
  const bare = { id: randomUUID(), question: "持仓分布", after: research.id };
  const local = { ...bare, local: true as const };
  const input = { ...local, allocation: true as const };
  await assert.rejects(
    beginConversationReply(db, id, { ...bare, allocation: true }),
    { status: 400 }
  );
  await assert.rejects(
    beginConversationReply(db, id, { ...input, historyMonth: "2026-12" }),
    { status: 400 }
  );
  await assert.rejects(
    beginConversationReply(db, id, { ...input, holdingsOnly: true }),
    { status: 400 }
  );
  const start = await beginConversationReply(db, id, input);
  const pending = start.turns?.at(-1);
  assert.ok(start.attempt && pending);
  assert.deepEqual(pending, {
    id: input.id,
    question: input.question,
    answer: null,
    allocation: true,
    local: true,
  });
  await assert.rejects(
    finishConversationReply(db, id, start.attempt, pending, {
      text: "CSV 回答",
      review: { kind: "portfolio", importedAt: allocationScope.importedAt },
    }),
    { status: 502 }
  );
  await finishConversationReply(db, id, start.attempt, pending);
  await assert.rejects(beginConversationReply(db, id, local), { status: 409 });
  const retry = await beginConversationReply(db, id, input);
  const retried = retry.turns?.at(-1);
  assert.ok(retry.attempt && retried);
  assert.deepEqual(retried, pending);
  const saved = await finishConversationReply(
    db,
    id,
    retry.attempt,
    retried,
    allocationReply
  );
  assert.deepEqual(saved, {
    ...pending,
    answer: allocationReply.text,
    review: allocationReply.review,
    allocationChart: allocationReply.allocationChart,
  });
  assert.deepEqual((await beginConversationReply(db, id, input)).saved, saved);
  await assert.rejects(beginConversationReply(db, id, local), { status: 409 });
  const follow = {
    ...input,
    id: randomUUID(),
    question: "下一页",
    after: input.id,
  };
  const next = await beginConversationReply(db, id, follow);
  const nextTurn = next.turns?.at(-1);
  assert.ok(next.attempt && nextTurn);
  const response = await finishConversationReply(
    db,
    id,
    next.attempt,
    nextTurn,
    {
      text: "没有下一页",
      review: allocationReply.review,
    }
  );
  assert.ok(!Object.hasOwn(response, "allocationChart"));
  assert.deepEqual((await readConversation(db, id)).turns, [
    research,
    saved,
    response,
  ]);
  const csv = await beginConversationReply(db, id, {
    ...local,
    id: randomUUID(),
    after: nextTurn.id,
  });
  const csvTurn = csv.turns?.at(-1);
  assert.ok(csv.attempt && csvTurn);
  await assert.rejects(
    finishConversationReply(db, id, csv.attempt, csvTurn, allocationReply),
    { status: 502 }
  );
  await finishConversationReply(db, id, csv.attempt, csvTurn);
  const resume = await beginConversationReply(db, id, {
    id: randomUUID(),
    question: "确认保存",
    after: csvTurn.id,
  });
  assert.equal(resume.turns?.at(-1)?.confirmingDraftId, draftId);
});

function holdingFilingReply() {
  const issuer = { source: "smic", issuerId: "688981" } as const;
  const { importedAt } = allocationScope;
  const head = randomUUID();
  const filedOn = "2026-11-12";
  const thesis = {
    ...issuer,
    id: randomUUID(),
    revision: 1,
    rationale: "首次记录的投资理由",
    reviewQuestion: "库存周转如何？",
    createdAt: "2026-10-01T00:00:00Z",
  };
  const finding = {
    source: issuer.source,
    accession: "smic-2026q3-47def3df22eaaa2b",
    form: "季度业绩公告",
    filedOn,
    title: "合成季度公告",
    url: "https://smic.cdn.shwebspace.com/uploads/fixture/ER_EN.pdf",
    summary: "本机披露摘要",
    questionAtReview: "当时核对库存",
    thesisAtReview: thesis,
    priorDecision: null,
    followUpSummary: null,
    latestDecision: {
      id: randomUUID(),
      createdAt: importedAt,
      assessment: "revisit",
      note: "仅本人可见的复查笔记",
      followUpQuestion: "成本是否变化？",
    },
  } as const;
  return {
    text: "持仓财报与本人判断",
    review: {
      kind: "holding-filings",
      importedAt,
      offset: 0,
      selected: 1,
      issuers: [issuer],
      head,
    },
    holdingFilings: {
      importedAt,
      unmatched: 0,
      funds: 0,
      incomplete: 0,
      secConfigured: false,
      selected: 1,
      items: [
        {
          issuer,
          symbols: ["688981.SH"],
          count: 1,
          active: 1,
          paused: 0,
          stopped: 0,
          pending: 0,
          latestOn: filedOn,
        },
      ],
      detail: {
        thesis: {
          ...thesis,
          id: randomUUID(),
          revision: 2,
          rationale: "近期修订的理由",
          createdAt: importedAt,
        },
        offset: 0,
        total: 1,
        records: [
          {
            id: head,
            question: "现在跟踪成本",
            status: "active",
            cadence: "weekly",
            checkedAt: importedAt,
            lastCheckFailed: false,
            finding,
          },
        ],
      },
    },
  } satisfies ChatResponse;
}

test("holding filings retry once, preserve historical evidence and cannot become holdings answers", {
  skip: !connectionString,
}, async (t) => {
  assert.ok(connectionString);
  const database = createDatabase({ connectionString });
  const { db } = database;
  const id = randomUUID();
  t.after(async () => {
    try {
      await db.delete(conversations).where(eq(conversations.id, id));
    } finally {
      await database.close();
    }
  });
  await migrateTestDatabase(database);
  await createConversation(db, id);
  const bare = { id: randomUUID(), question: "F1 的投资理由", after: null };
  const input = { ...bare, local: true as const, allocation: true as const };
  const start = await beginConversationReply(db, id, input);
  const pending = start.turns?.at(-1);
  assert.ok(start.attempt && pending);
  await finishConversationReply(db, id, start.attempt, pending);
  const retry = await beginConversationReply(db, id, input);
  const turn = retry.turns?.at(-1);
  assert.ok(retry.attempt && turn);
  assert.deepEqual(turn, pending);
  const reply = holdingFilingReply();
  await assert.rejects(
    finishConversationReply(db, id, start.attempt, pending, reply),
    { status: 409 }
  );
  await assert.rejects(
    finishConversationReply(db, id, retry.attempt, turn, {
      ...reply,
      review: { ...reply.review, head: randomUUID() },
    }),
    { status: 502 }
  );
  const saved = await finishConversationReply(
    db,
    id,
    retry.attempt,
    turn,
    reply
  );
  assert.deepEqual(saved, {
    ...turn,
    answer: reply.text,
    review: reply.review,
    holdingFilings: reply.holdingFilings,
  });
  assert.deepEqual((await beginConversationReply(db, id, input)).saved, saved);
  await assert.rejects(
    beginConversationReply(db, id, { ...bare, holdingsOnly: true }),
    { status: 409 }
  );
  const next = await beginConversationReply(db, id, {
    id: randomUUID(),
    question: "我有哪些持仓？",
    after: input.id,
    holdingsOnly: true,
  });
  const current = next.turns?.at(-1);
  assert.ok(next.attempt && current);
  await assert.rejects(
    finishConversationReply(db, id, next.attempt, current, reply),
    { status: 502 }
  );
  await assert.rejects(
    finishConversationReply(db, id, next.attempt, current, {
      text: reply.text,
      review: reply.review,
    }),
    { status: 502 }
  );
  await finishConversationReply(db, id, next.attempt, current, {
    text: "持仓明细",
  });
  assert.deepEqual((await readConversation(db, id)).turns, [
    saved,
    {
      id: current.id,
      question: current.question,
      holdingsOnly: true,
      answer: "持仓明细",
    },
  ]);
});

test("retrying F1 retains the same 48 preceding turns, including the oldest local filing scope", {
  skip: !connectionString,
}, async (t) => {
  assert.ok(connectionString);
  const database = createDatabase({ connectionString });
  const { db } = database;
  const id = randomUUID();
  t.after(async () => {
    try {
      await db.delete(conversations).where(eq(conversations.id, id));
    } finally {
      await database.close();
    }
  });
  await migrateTestDatabase(database);
  const mode = { local: true, allocation: true } as const;
  const { text, review, holdingFilings } = holdingFilingReply();
  const local = {
    ...mode,
    id: randomUUID(),
    question: "持仓财报",
    answer: text,
    review,
    holdingFilings,
  };
  const others = Array.from({ length: 47 }, () => ({
    id: randomUUID(),
    holdingsOnly: true as const,
    question: "当前市值",
    answer: "持仓回答",
  }));
  const older = { id: randomUUID(), question: "更早的问题", answer: "旧回答" };
  await createConversation(db, id, [older, local, ...others]);
  const input = {
    ...mode,
    id: randomUUID(),
    question: "F1",
    after: others.at(-1)?.id ?? null,
  };
  const initial = await beginConversationReply(db, id, input);
  const pending = initial.turns?.at(-1);
  assert.ok(initial.attempt && pending);
  assert.deepEqual(initial.turns.slice(0, -1), [local, ...others]);
  await finishConversationReply(db, id, initial.attempt, pending);
  const retry = await beginConversationReply(db, id, input);
  assert.ok(retry.attempt);
  assert.equal(retry.turns.length, initial.turns.length);
  assert.deepEqual(retry.turns, initial.turns);
});

test("a retried monthly timeline and its selected detail reopen with their original data", {
  skip: !connectionString,
}, async (t) => {
  assert.ok(connectionString);
  const database = createDatabase({ connectionString });
  const { db } = database;
  const id = randomUUID();
  t.after(async () => {
    try {
      await db.delete(conversations).where(eq(conversations.id, id));
    } finally {
      await database.close();
    }
  });
  await migrateTestDatabase(database);
  await createConversation(db, id);
  const input = {
    id: randomUUID(),
    question: "交易时间线",
    after: null,
    local: true as const,
    historyMonth: "2026-12",
  };
  const scope = {
    kind: "ths" as const,
    month: input.historyMonth,
    revision: randomUUID(),
    view: "trades" as const,
  };
  const page = { offset: 0, choices: ["#1-1"] };
  const reply = {
    text: "本月一笔买入",
    review: { ...scope, ...page },
    timeline: {
      kind: "month",
      offset: 0,
      count: 1,
      items: [
        {
          ref: "#1-1",
          date: "2026-12-02",
          account: 1,
          book: "stock",
          currency: "CNY",
          label: "示例 S1",
          operation: "买入",
          quantity: "1",
          price: "20",
          amount: "-20",
          fee: "0",
        },
      ],
    },
  } satisfies ChatResponse;
  const first = await beginConversationReply(db, id, input);
  const pending = first.turns?.at(-1);
  assert.ok(first.attempt && pending);
  await finishConversationReply(db, id, first.attempt, pending);
  const retry = await beginConversationReply(db, id, input);
  const retried = retry.turns?.at(-1);
  assert.ok(retry.attempt && retried);
  assert.deepEqual(retried, pending);
  await assert.rejects(
    finishConversationReply(db, id, first.attempt, pending, reply),
    { status: 409 }
  );
  const saved = await finishConversationReply(
    db,
    id,
    retry.attempt,
    retried,
    reply
  );
  assert.deepEqual(saved, {
    ...pending,
    answer: reply.text,
    review: reply.review,
    timeline: reply.timeline,
  });
  assert.deepEqual((await beginConversationReply(db, id, input)).saved, saved);
  await assert.rejects(
    beginConversationReply(db, id, { ...input, historyMonth: "2026-11" }),
    { status: 409 }
  );
  const detail = {
    ...input,
    id: randomUUID(),
    question: "查看 #1-1",
    after: input.id,
  };
  const next = await beginConversationReply(db, id, detail);
  const selected = next.turns?.at(-1);
  assert.ok(next.attempt && selected);
  const answer = await finishConversationReply(db, id, next.attempt, selected, {
    text: "这笔的手续费为 0",
    review: { ...scope, account: 1, entry: 1, timelineOrigin: page },
    timeline: { ...reply.timeline, selected: "#1-1" },
  });
  assert.equal(answer.timeline?.selected, "#1-1");
  assert.deepEqual((await readConversation(db, id)).turns, [saved, answer]);
  assert.deepEqual(
    (await beginConversationReply(db, id, detail)).saved,
    answer
  );
  const holdings = await beginConversationReply(db, id, {
    id: randomUUID(),
    question: "当前持仓",
    after: detail.id,
    holdingsOnly: true,
  });
  const cloud = holdings.turns?.at(-1);
  assert.ok(holdings.attempt && cloud);
  await assert.rejects(
    finishConversationReply(db, id, holdings.attempt, cloud, reply),
    { status: 502 }
  );
  await finishConversationReply(db, id, holdings.attempt, cloud);
  assert.equal((await readConversation(db, id)).turns.at(-1)?.answer, null);
});

function habitAnswer(month: string) {
  const revision = randomUUID();
  const dates = { start: `${month}-01`, end: `${month}-05` };
  const page = { view: "deviations", count: 1, offset: 0 } as const;
  const evidence = { group: 1, count: 2, offset: 0, selected: 2 };
  const trade = {
    date: `${month}-03`,
    name: "示例 A",
    account: 1,
    sourceAccount: 1,
  };
  return {
    text: "E2 是同日双向交易中的卖出记录。",
    review: {
      ...page,
      kind: "habits",
      month,
      revision,
      profileRevision: randomUUID(),
      period: { ...dates, versions: [revision] },
      evidence,
    },
    habits: {
      ...dates,
      ...page,
      total: 2,
      buys: 1,
      sells: 1,
      excluded: 0,
      activeDays: 1,
      repeatCount: 0,
      bothCount: 1,
      deviationCount: 1,
      groups: [
        {
          number: 1,
          kind: "both",
          title: "示例 A 同日双向交易",
          buys: 1,
          sells: 1,
          days: 1,
          breaches: [1],
        },
      ],
      evidence: {
        ...evidence,
        rows: [
          { ...trade, number: 1, entry: 1, operation: "买入", side: "buy" },
          { ...trade, number: 2, entry: 2, operation: "卖出", side: "sell" },
        ],
      },
    },
  } satisfies ChatResponse;
}

test("monthly habit evidence replays once and stays out of other months and provider answers", {
  skip: !connectionString,
}, async (t) => {
  assert.ok(connectionString);
  const database = createDatabase({ connectionString });
  const { db } = database;
  const id = randomUUID();
  t.after(async () => {
    try {
      await db.delete(conversations).where(eq(conversations.id, id));
    } finally {
      await database.close();
    }
  });
  await migrateTestDatabase(database);
  await createConversation(db, id);
  const bare = { id: randomUUID(), question: "原则偏差 G1 的 E2", after: null };
  const input = { ...bare, local: true as const, historyMonth: "2026-12" };
  const reply = habitAnswer(input.historyMonth);
  const first = await beginConversationReply(db, id, input);
  const pending = first.turns?.at(-1);
  assert.ok(first.attempt && pending);
  await finishConversationReply(db, id, first.attempt, pending);
  const retry = await beginConversationReply(db, id, input);
  const turn = retry.turns?.at(-1);
  assert.ok(retry.attempt && turn);
  assert.deepEqual(turn, pending);
  await assert.rejects(
    finishConversationReply(db, id, first.attempt, pending, reply),
    { status: 409 }
  );
  await assert.rejects(
    finishConversationReply(
      db,
      id,
      retry.attempt,
      turn,
      habitAnswer("2026-11")
    ),
    { status: 502 }
  );
  await assert.rejects(
    finishConversationReply(db, id, retry.attempt, turn, {
      ...reply,
      review: {
        ...reply.review,
        evidence: { ...reply.review.evidence, selected: 1 },
      },
    }),
    { status: 502 }
  );
  const saved = await finishConversationReply(
    db,
    id,
    retry.attempt,
    turn,
    reply
  );
  assert.deepEqual(saved, {
    ...turn,
    answer: reply.text,
    review: reply.review,
    habits: reply.habits,
  });
  assert.deepEqual((await readConversation(db, id)).turns, [saved]);
  assert.deepEqual((await beginConversationReply(db, id, input)).saved, saved);
  await assert.rejects(
    beginConversationReply(db, id, { ...input, historyMonth: "2026-11" }),
    { status: 409 }
  );
  await assert.rejects(
    beginConversationReply(db, id, { ...bare, holdingsOnly: true }),
    { status: 409 }
  );
  const next = await beginConversationReply(db, id, {
    id: randomUUID(),
    question: "当前持仓",
    after: input.id,
    holdingsOnly: true,
  });
  const current = next.turns?.at(-1);
  assert.ok(next.attempt && current);
  for (const privateReply of [
    reply,
    { text: reply.text, review: reply.review },
    { text: reply.text, habits: reply.habits },
  ]) {
    // biome-ignore lint/performance/noAwaitInLoops: each rejected write uses the same active attempt.
    await assert.rejects(
      finishConversationReply(db, id, next.attempt, current, privateReply),
      { status: 502 }
    );
  }
  await finishConversationReply(db, id, next.attempt, current, {
    text: "仅当前持仓",
  });
  assert.deepEqual((await readConversation(db, id)).turns, [
    saved,
    { ...current, answer: "仅当前持仓" },
  ]);
});

function positionAnswer(month: string) {
  const revision = randomUUID();
  const dates = { start: `${month}-01`, end: `${month}-04` };
  const stock = { symbol: "000011", account: 1 };
  return {
    text: "本机仓位变化，净买入 100 股",
    review: {
      ...stock,
      kind: "ths",
      month,
      revision,
      view: "positions",
      period: { ...dates, versions: [revision] },
      position: { snapshotAt: null, choices: [] },
      offset: 0,
    },
    positionChart: {
      kind: "detail",
      snapshotAt: null,
      offset: 0,
      count: 1,
      canReturn: false,
      items: [
        {
          ...dates,
          ...stock,
          label: "演示",
          data: {
            trades: 1,
            bought: "100",
            sold: "0",
            net: "100",
            reconciled: false,
            opening: null,
            closing: null,
            weightChange: null,
            weightEffects: null,
            valuation: null,
            steps: [],
          },
        },
      ],
    },
  } satisfies ChatResponse;
}

test("position charts survive a retry and cannot be saved as a provider answer", {
  skip: !connectionString,
}, async (t) => {
  assert.ok(connectionString);
  const database = createDatabase({ connectionString });
  const { db } = database;
  const id = randomUUID();
  t.after(async () => {
    try {
      await db.delete(conversations).where(eq(conversations.id, id));
    } finally {
      await database.close();
    }
  });
  await migrateTestDatabase(database);
  await createConversation(db, id);
  const input = {
    id: randomUUID(),
    question: "仓位变化图",
    after: null,
    local: true as const,
    historyMonth: "2026-12",
  };
  const first = await beginConversationReply(db, id, input);
  const pending = first.turns?.at(-1);
  assert.ok(first.attempt && pending);
  await finishConversationReply(db, id, first.attempt, pending);
  const retry = await beginConversationReply(db, id, input);
  const retried = retry.turns?.at(-1);
  assert.ok(retry.attempt && retried);
  assert.deepEqual(retried, pending);
  const reply = positionAnswer(input.historyMonth);
  await assert.rejects(
    finishConversationReply(
      db,
      id,
      retry.attempt,
      retried,
      positionAnswer("2026-11")
    ),
    { status: 502 }
  );
  const saved = await finishConversationReply(
    db,
    id,
    retry.attempt,
    retried,
    reply
  );
  assert.deepEqual(saved, {
    ...pending,
    answer: reply.text,
    review: reply.review,
    positionChart: reply.positionChart,
  });
  assert.deepEqual((await readConversation(db, id)).turns, [saved]);
  assert.deepEqual((await beginConversationReply(db, id, input)).saved, saved);
  const cloudInput = {
    id: input.id,
    question: input.question,
    after: input.after,
    holdingsOnly: true as const,
  };
  await assert.rejects(beginConversationReply(db, id, cloudInput), {
    status: 409,
  });
  const cloud = await beginConversationReply(db, id, {
    ...cloudInput,
    id: randomUUID(),
    question: "当前仓位是多少？",
    after: input.id,
  });
  const holding = cloud.turns?.at(-1);
  assert.ok(cloud.attempt && holding);
  await assert.rejects(
    finishConversationReply(db, id, cloud.attempt, holding, reply),
    { status: 502 }
  );
  await finishConversationReply(db, id, cloud.attempt, holding, {
    text: "当前持仓",
  });
  assert.deepEqual((await readConversation(db, id)).turns, [
    saved,
    { ...holding, answer: "当前持仓" },
  ]);
});

test("a newer finding in another conversation cannot take precedence over the originating mandate", {
  skip: !connectionString,
}, async () => {
  assert.ok(connectionString);
  const database = createDatabase({ connectionString });
  try {
    await migrateTestDatabase(database);
    await database.db.transaction(async (tx) => {
      const sample = () => ({
        conversationId: randomUUID(),
        mandateId: randomUUID(),
      });
      const first = sample();
      const rows = [first, sample()];
      const owners = rows.map((row) => row.conversationId);
      const tasks = rows.map((row) => row.mandateId);
      await tx.insert(conversations).values(owners.map((id) => ({ id })));
      const question = "按周跟踪经营现金流";
      const evidence = {
        source: "smic" as const,
        accession: "smic-2026q3-1111111111111111",
        form: "季度业绩公告",
        filedOn: "2026-11-12",
        title: "合成公告",
        url: "https://smic.cdn.shwebspace.com/uploads/example/report.pdf",
        summary: "合成摘要",
      };
      await tx.insert(conversationTurns).values(
        rows.map(({ mandateId, conversationId }) => ({
          id: mandateId,
          conversationId,
          turn: { id: mandateId, question, answer: "已记录" },
        }))
      );
      await tx.insert(mandates).values(
        tasks.map((id) => ({
          id,
          issuerId: "688981",
          source: "smic" as const,
          question,
          cadence: "weekly" as const,
        }))
      );
      await tx.insert(mandateFindings).values(
        tasks.map((mandateId, index) => ({
          mandateId,
          accession: evidence.accession,
          filedOn: evidence.filedOn,
          collectedAt: new Date(Date.UTC(2400, index, 1)),
          questionAtReview: question,
          evidence,
        }))
      );
      const formId = randomUUID();
      await tx.insert(mandates).values({
        id: formId,
        issuerId: "688981",
        source: "smic",
        question,
        cadence: "weekly",
      });
      await tx.insert(mandateFindings).values({
        mandateId: formId,
        accession: evidence.accession,
        filedOn: evidence.filedOn,
        collectedAt: new Date(Date.UTC(2500, 1, 1)),
        questionAtReview: question,
        evidence,
      });
      tasks.push(formId);
      const delivered = await deliverConversationFiling(
        tx,
        first.conversationId,
        (entry) => entry.filing.summary
      );
      assert.equal(delivered?.filing?.mandateId, first.mandateId);
      const [finding] = await tx
        .select({
          announced: mandateFindings.announcedInChat,
          isRead: mandateFindings.isRead,
        })
        .from(mandateFindings)
        .where(eq(mandateFindings.mandateId, first.mandateId));
      assert.deepEqual(finding, { announced: true, isRead: false });
      await tx.delete(mandates).where(inArray(mandates.id, tasks));
      await tx.delete(conversations).where(inArray(conversations.id, owners));
    });
  } finally {
    await database.close();
  }
});
