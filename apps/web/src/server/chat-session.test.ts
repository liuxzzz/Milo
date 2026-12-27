import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { ConversationTurn as ChatTurn } from "@milo/contracts";
import {
  chatBodyLimit,
  chatRequestSchema,
  conversationMessageSchema,
  conversationTurnSchema,
} from "@milo/contracts";
import { chatPayload } from "../lib/chat-context";

function question(
  questionText: string,
  answer: string | null = null
): ChatTurn {
  return { id: randomUUID(), question: questionText, answer };
}

test("chat requests include answered turns in order and skip unanswered requests", () => {
  const complete = question("这家公司是谁？", "台积电。");
  const latest = question("它的库存呢？");
  const { body, shortened } = chatPayload([
    complete,
    question("已停止的提问"),
    latest,
  ]);
  assert.equal(shortened, false);
  assert.deepEqual(chatRequestSchema.parse(JSON.parse(body)).messages, [
    { role: "user", content: complete.question },
    { role: "assistant", content: complete.answer },
    { role: "user", content: latest.question },
  ]);
});

test("long Chinese transcripts fit UTF-8 transport and turn limits while preserving recent context", () => {
  const turns = Array.from({ length: 50 }, (_, i) =>
    question(`第${i}轮${"问".repeat(2100)}`, `回答${i}${"答".repeat(8000)}`)
  );
  const latest = question("那上季呢？");
  const saved = [...turns.slice(-47), latest];
  const { body, shortened } = chatPayload(saved);
  assert.ok(shortened && Buffer.byteLength(body, "utf8") <= chatBodyLimit);
  const { messages } = chatRequestSchema.parse(JSON.parse(body));
  assert.ok(messages.length >= 3 && messages.length <= 24);
  assert.equal(messages.at(-1)?.content, latest.question);
  assert.ok(messages.at(-2)?.content.startsWith("回答49"));
  assert.equal(saved.at(-1), latest);
  assert.deepEqual(chatPayload(saved), chatPayload([...turns, latest]));
});

test("proactive updates are assistant-only; a retry keeps its exact disclosure and pending draft", () => {
  const filing = {
    mandateId: randomUUID(),
    accession: "smic-2026q3-47def3df22eaaa2b",
  };
  const draftId = randomUUID();
  const notice: ChatTurn = {
    ...question("", "公告内容"),
    announcement: true,
    filing,
  };
  const current = {
    ...question("确认保存"),
    filing,
    confirmingDraftId: draftId,
  };
  const { body } = chatPayload([notice, current]);
  assert.deepEqual(chatRequestSchema.parse(JSON.parse(body)), {
    filing,
    draftId,
    turnsSinceFiling: 0,
    messages: [{ role: "user", content: "确认保存" }],
  });
});

test("a company named after a delivery stays newer than that filing when chat history is trimmed", () => {
  const filing = {
    mandateId: randomUUID(),
    accession: "smic-2026q3-47def3df22eaaa2b",
  };
  const notice: ChatTurn = {
    ...question("", "委托更新"),
    announcement: true,
    filing,
  };
  const latest = { ...question("我现在更关注毛利率"), filing };
  const apple = question("接下来聊苹果 AAPL", "好");
  const payload = (turns: ChatTurn[]) =>
    chatRequestSchema.parse(JSON.parse(chatPayload(turns).body));
  assert.equal(payload([apple, notice, latest]).turnsSinceFiling, 0);
  assert.equal(
    payload([notice, apple, question("未答"), latest]).turnsSinceFiling,
    1
  );
  const many = Array.from({ length: 20 }, () => apple);
  const clipped = payload([notice, ...many, latest]);
  assert.equal(clipped.turnsSinceFiling, 11);
  assert.equal(clipped.messages.length, 23);
  assert.ok(
    !chatRequestSchema.safeParse({ ...clipped, turnsSinceFiling: 12 }).success
  );
});

test("a local review hands on a structured scope, never its transcript or a cloud draft", () => {
  const review = {
    kind: "journal" as const,
    revision: randomUUID(),
    tradeId: "T03",
    account: "private-account",
    start: "2026-10-01",
    end: "2026-10-30",
    view: "summary" as const,
  };
  const cloud = question("public question", "public answer");
  const local = {
    ...question("private question", "private answer"),
    local: true as const,
    review,
  };
  const localTurn = {
    ...question("follow up"),
    local: true as const,
    confirmingDraftId: randomUUID(),
  };
  const next = chatRequestSchema.parse(
    JSON.parse(chatPayload([cloud, local, localTurn]).body)
  );
  assert.deepEqual(next, {
    local: true,
    review,
    messages: [{ role: "user", content: "follow up" }],
  });
  const remote = chatPayload([cloud, local, question("research")]).body;
  assert.ok(
    !(remote.includes("private") || remote.includes("T03")) &&
      remote.includes("public answer")
  );
  assert.equal(
    chatRequestSchema.safeParse({ ...next, local: undefined }).success,
    false
  );
});

test("holdings, local reviews and legacy research retain separate follow-up context", () => {
  const filing = {
    mandateId: randomUUID(),
    accession: "smic-2026q3-47def3df22eaaa2b",
  };
  const draftId = randomUUID();
  const review = {
    kind: "portfolio" as const,
    importedAt: "2026-10-23T08:45:00Z",
    account: "local-only-account",
  };
  const history: ChatTurn[] = [
    { ...question("研究问题", "研究回答"), draftId },
    { ...question("", "公告"), announcement: true, filing },
    { ...question("复盘问题", "复盘回答"), local: true, review },
    { ...question("持仓问题", "持仓回答"), holdingsOnly: true },
    { ...question("已中断"), holdingsOnly: true },
  ];
  const payload = (current: ChatTurn) =>
    chatRequestSchema.parse(
      JSON.parse(chatPayload([...history, current]).body)
    );
  const latest = question("继续");
  const followUp = { role: "user", content: latest.question };
  assert.deepEqual(
    payload({
      ...latest,
      holdingsOnly: true,
      filing,
      confirmingDraftId: draftId,
    }),
    {
      holdingsOnly: true,
      messages: [
        { role: "user", content: "持仓问题" },
        { role: "assistant", content: "持仓回答" },
        followUp,
      ],
    }
  );
  assert.deepEqual(payload(latest), {
    messages: [
      { role: "user", content: "研究问题" },
      { role: "assistant", content: "研究回答" },
      followUp,
    ],
  });
  assert.deepEqual(payload({ ...latest, local: true }), {
    local: true,
    review,
    messages: [followUp],
  });
});

test("holdings-only requests and persisted turns reject mixed modes and capabilities", () => {
  const turn = question("当前持仓");
  const message = {
    id: turn.id,
    question: turn.question,
    after: null,
    holdingsOnly: true,
  };
  assert.ok(conversationTurnSchema.safeParse(turn).success);
  assert.ok(conversationMessageSchema.safeParse(message).success);
  assert.ok(
    !conversationMessageSchema.safeParse({ ...message, local: true }).success
  );
  const request = {
    holdingsOnly: true,
    messages: [{ role: "user", content: turn.question }],
  };
  for (const extra of [
    { local: true },
    {
      filing: {
        mandateId: randomUUID(),
        accession: "smic-2026q3-47def3df22eaaa2b",
      },
    },
    { draftId: randomUUID() },
    { review: { kind: "portfolio", importedAt: "2026-10-23T08:45:00Z" } },
  ]) {
    assert.ok(!chatRequestSchema.safeParse({ ...request, ...extra }).success);
    assert.ok(
      !conversationTurnSchema.safeParse({
        ...turn,
        holdingsOnly: true,
        ...extra,
      }).success
    );
  }
  assert.ok(
    !chatRequestSchema.safeParse({ ...request, turnsSinceFiling: 0 }).success
  );
  for (const extra of [{ confirmingDraftId: randomUUID() }, { charts: [] }]) {
    assert.ok(
      !conversationTurnSchema.safeParse({
        ...turn,
        holdingsOnly: true,
        ...extra,
      }).success
    );
  }
});

test("allocation sends only the new question and the latest completed allocation scope", () => {
  const mode = { local: true, allocation: true } as const;
  const scope = {
    importedAt: "2026-12-27T00:00:00.000Z",
    currency: "CNY",
    account: 1,
    offset: 0,
    selected: 1,
  };
  const review = { kind: "allocation" as const, ...scope };
  const privateTurn = conversationTurnSchema.parse({
    ...question("本机的持仓分布", "账户1持有样例甲"),
    ...mode,
    review,
    allocationChart: {
      ...scope,
      accountCount: 1,
      currencies: ["CNY"],
      count: 1,
      total: "1357",
      largestPercent: "100.00",
      topThreePercent: "100.00",
      items: [
        {
          rank: 1,
          fund: false,
          symbol: "LOCAL",
          name: "样例甲",
          quantity: "2",
          marketValue: "1357",
          weightPercent: "100.00",
        },
      ],
    },
  });
  const csv = {
    ...question("CSV 持仓", "来自 CSV"),
    local: true as const,
    review: { kind: "portfolio" as const, importedAt: scope.importedAt },
  };
  const monthly = {
    ...question("查月报", "来自月报"),
    local: true as const,
    historyMonth: "2026-12",
    review: {
      kind: "ths" as const,
      month: "2026-12",
      revision: randomUUID(),
      view: "trades" as const,
    },
  };
  const other: ChatTurn[] = [
    csv,
    monthly,
    { ...question("仅持仓", "持仓答复"), holdingsOnly: true },
    question("研究", "研究答复"),
  ];
  const current = question("下一页");
  const followup = { ...current, ...mode };
  const payload = (prior: ChatTurn[], turn: ChatTurn) =>
    chatRequestSchema.parse(JSON.parse(chatPayload([...prior, turn]).body));
  const expected = {
    ...mode,
    messages: [{ role: "user", content: current.question }],
  };
  assert.deepEqual(payload(other, followup), expected);
  const history: ChatTurn[] = [
    {
      ...question("旧分布", "旧回答"),
      ...mode,
      review: { ...review, currency: "USD" },
    },
    privateTurn,
    ...other,
    { ...question("已停止"), ...mode },
  ];
  assert.deepEqual(payload(history, followup), { ...expected, review });
  // A completed, text-only response can clear a stale snapshot selection.
  assert.deepEqual(
    payload(
      [...history, { ...question("更新", "请重新选择"), ...mode }],
      followup
    ),
    expected
  );
  for (const flags of [
    {},
    { holdingsOnly: true as const },
    { local: true as const },
    { local: true as const, historyMonth: monthly.historyMonth },
  ]) {
    const next = { ...current, ...flags };
    assert.deepEqual(payload(history, next), payload(other, next));
    assert.deepEqual(
      payload([...other, privateTurn], next),
      payload(other, next)
    );
  }
});

test("holding filings resume from a local scope without forwarding questions, theses or evidence", () => {
  const mode = { local: true, allocation: true } as const;
  const issuer = { source: "smic", issuerId: "688981" };
  const importedAt = "2026-12-27T00:00:00Z";
  const head = randomUUID();
  const origin = {
    kind: "allocation",
    importedAt,
    offset: 0,
    selected: 1,
    currency: "CNY",
  };
  const review = {
    kind: "holding-filings",
    importedAt,
    issuers: [issuer],
    selected: 1,
    offset: 0,
    origin,
    head,
  };
  const detail = conversationTurnSchema.parse({
    ...question("H1 的财报", "本机查到的研究问题及投资理由"),
    ...mode,
    review,
    holdingFilings: {
      importedAt,
      unmatched: 0,
      funds: 0,
      incomplete: 0,
      secConfigured: false,
      rank: 1,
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
          latestOn: null,
        },
      ],
      detail: {
        thesis: {
          ...issuer,
          id: randomUUID(),
          createdAt: importedAt,
          revision: 1,
          rationale: "我的私人投资理由",
          reviewQuestion: "下次复查库存周转",
        },
        total: 1,
        offset: 0,
        records: [
          {
            id: head,
            question: "未公开的研究问题",
            cadence: "weekly",
            status: "active",
            checkedAt: null,
            lastCheckFailed: false,
            finding: null,
          },
        ],
      },
    },
  });
  const stopped = { ...question("这家公司的投资理由"), ...mode };
  const follow = { ...question("返回持仓财报"), ...mode };
  const local = chatPayload([detail, stopped, follow]);
  const messages = [{ role: "user", content: follow.question }];
  assert.deepEqual(chatRequestSchema.parse(JSON.parse(local.body)), {
    ...mode,
    review,
    messages,
  });
  for (const flags of [
    {},
    { holdingsOnly: true as const },
    { local: true as const },
    { local: true as const, historyMonth: "2026-12" },
  ]) {
    const prior = { ...question("先前提问", "先前回复"), ...flags };
    const next = { ...question("继续"), ...flags };
    assert.deepEqual(
      chatPayload([prior, detail, stopped, next]),
      chatPayload([prior, next])
    );
    assert.ok(
      !chatRequestSchema.safeParse({ ...flags, review, messages }).success
    );
    assert.ok(
      !conversationTurnSchema.safeParse({
        ...detail,
        allocation: undefined,
        local: undefined,
        ...flags,
      }).success
    );
  }
});

test("a malformed allocation turn cannot fall through to a provider request", () => {
  const turn = { ...question("分布私密问题"), allocation: true as const };
  for (const flags of [
    {},
    { local: true as const, holdingsOnly: true as const },
    { local: true as const, historyMonth: "2026-12" },
  ]) {
    assert.throws(() => chatPayload([{ ...turn, ...flags }]), {
      message: "请在本机持仓分布模式中提问。",
    });
  }
});

test("a timeline detail returns to its own monthly page without forwarding trade data", () => {
  const month = "2026-12";
  const mode = { local: true, historyMonth: month } as const;
  const review = {
    kind: "ths" as const,
    month,
    revision: randomUUID(),
    view: "trades" as const,
    account: 1,
    entry: 1,
    timelineOrigin: { offset: 0, choices: ["#1-1"] },
  };
  const detail = conversationTurnSchema.parse({
    ...question("查看 #1-1", "本机备注和买入金额"),
    ...mode,
    review,
    timeline: {
      kind: "month",
      offset: 0,
      count: 1,
      selected: "#1-1",
      items: [
        {
          ref: "#1-1",
          date: "2026-12-02",
          account: 1,
          book: "stock",
          currency: "CNY",
          label: "私有证券 S1",
          operation: "买入",
          quantity: "1",
          price: "1357.25",
          amount: "-1357.25",
          fee: "0",
        },
      ],
    },
  });
  assertMonthlyIsolation(detail, "返回时间线");
});

test("position lists, details and comparisons keep chart data out of every follow-up", () => {
  const month = "2026-12";
  const revision = randomUUID();
  const dates = { start: "2026-12-01", end: "2026-12-04" };
  const period = { ...dates, versions: [revision] };
  const stock = { symbol: "000011", account: 1 };
  const scope = { kind: "ths", month, revision } as const;
  const detail = conversationTurnSchema.parse({
    ...question("查看仓位变化图", "本地数量和持仓数据"),
    local: true,
    historyMonth: month,
    review: {
      ...stock,
      ...scope,
      view: "positions",
      period,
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
          label: "私有股票",
          data: {
            trades: 1,
            bought: "1357",
            sold: "0",
            net: "1357",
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
  });
  const chart = detail.positionChart;
  const item = chart?.items[0];
  assert.ok(chart && item);
  const list = conversationTurnSchema.parse({
    ...detail,
    review: {
      ...scope,
      view: "positions",
      period,
      position: { snapshotAt: null, choices: [1, 2] },
      offset: 0,
    },
    positionChart: {
      ...chart,
      kind: "list",
      count: 2,
      items: [
        { ...item, ref: "P1" },
        { ...item, ref: "P2", label: "另一只股票", symbol: "000012" },
      ],
    },
  });
  const earlier = { start: "2026-11-01", end: "2026-11-04" };
  const paired = conversationTurnSchema.parse({
    ...detail,
    review: {
      ...scope,
      ...stock,
      view: "comparison",
      comparison: {
        earlier: { ...earlier, versions: [randomUUID()] },
        later: period,
        filter: "all",
        choices: [],
        snapshotAt: null,
      },
    },
    positionChart: {
      ...chart,
      kind: "comparison",
      count: 2,
      items: [{ ...item, ...earlier }, item],
    },
  });
  assertMonthlyIsolation(list, "P1");
  assertMonthlyIsolation(detail, "单位市值变化");
  assertMonthlyIsolation(paired, "这只股票的同期交易流水");
});

function assertMonthlyIsolation(detail: ChatTurn, followup: string) {
  assert.ok(detail.local && detail.historyMonth && detail.review);
  const mode = { local: true, historyMonth: detail.historyMonth } as const;
  const current = { ...question(followup), ...mode };
  const interrupted = { ...question("中断的操作"), ...mode };
  const context = chatPayload([detail, interrupted, current]);
  assert.deepEqual(chatRequestSchema.parse(JSON.parse(context.body)), {
    ...mode,
    review: detail.review,
    messages: [{ role: "user", content: current.question }],
  });
  for (const flags of [
    {},
    { holdingsOnly: true as const },
    { local: true as const },
    { local: true as const, allocation: true as const },
    { local: true as const, historyMonth: "2026-11" },
  ]) {
    const previous = { ...question("上次提问", "正常答复"), ...flags };
    const next = { ...question("继续"), ...flags };
    const isolated = chatPayload([previous, next]);
    assert.deepEqual(chatPayload([previous, detail, next]), isolated);
    assert.equal(
      conversationTurnSchema.safeParse({
        ...detail,
        local: undefined,
        historyMonth: undefined,
        ...flags,
      }).success,
      false
    );
  }
}
