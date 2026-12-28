import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createDatabase } from "@milo/db";
import { z } from "zod";
import { chatHoldings } from "./chat-holdings.js";
import {
  issuerInText,
  mandateCadence,
  mandateResearch,
  mandateSubject,
  permitsWrite,
  quotedPreference,
} from "./chat-intent.js";
import { createChatTools } from "./chat-tools.js";

test("model tools hide private questions in mandate lists and historical filing copies", async (t) => {
  const database = createDatabase({
    connectionString: "postgresql://127.0.0.1:1/unused",
  });
  t.after(() => database.close());
  const issuer = { source: "smic", issuerId: "688981" };
  const secret = "每周跟踪中芯国际，按我的投资原则，单只持仓不超过17%";
  const habit = "中芯国际 G17 的操作习惯";
  const scenario = "试算 H1 调至 13.75%";
  const ordinary = "每周跟踪中芯国际毛利率";
  const filing = {
    decisions: [
      {
        id: randomUUID(),
        assessment: "keep",
        note: "调仓试算结果，剩余 1234 元",
        followUpQuestion: scenario,
        createdAt: new Date(),
      },
    ],
    evidence: { summary: "公开数据" },
    mandate: issuer,
    questionAtReview: habit,
    followUpSummary: "调仓试算结果，剩余 1234 元",
    thesisAtReview: {
      ...issuer,
      id: randomUUID(),
      revision: 1,
      rationale: scenario,
      reviewQuestion: "继续关注营业收入",
      createdAt: new Date(),
    },
  };
  const id = randomUUID();
  const mandate = {
    ...issuer,
    createdAt: new Date(),
    decisions: [],
    status: "active",
  };
  t.mock.method(database.db.query.mandates, "findMany", async () => [
    {
      ...mandate,
      id,
      question: secret,
      findings: [{ ...filing, decisions: [] }],
    },
    { ...mandate, id: randomUUID(), question: scenario, findings: [] },
    { ...mandate, id: randomUUID(), question: ordinary, findings: [] },
  ]);
  t.mock.method(database.db.query.mandateFindings, "findMany", async () => [
    filing,
  ]);
  const tools = createChatTools(
    database.db,
    () => assert.fail("unexpected lookup"),
    false,
    new AbortController().signal,
    { userText: "列出我的委托" },
    { mandateId: id, accession: "smic-2026q3-0123456789abcdef" }
  );
  const results = await Promise.all([
    tools.read_mandates.execute?.({ offset: 0 }, {}),
    tools.read_decisions.execute?.({ issuer: "中芯国际" }, {}),
    tools.read_review_queue.execute?.({ offset: 0 }, {}),
    tools.read_displayed_filing?.execute?.({}, {}),
  ]);
  for (const [index, result] of results.entries()) {
    const body = JSON.stringify(result);
    assert.ok(body.includes("请在本机查看"), body);
    assert.ok(!body.includes("17%"));
    assert.ok(!body.includes("G17"));
    assert.ok(!body.includes("13.75%"));
    assert.ok(!body.includes("1234 元"));
    assert.ok(body.includes(index < 2 ? ordinary : "公开数据"));
  }
  assert.equal(filing.questionAtReview, habit);
  filing.questionAtReview = scenario;
  const copy = await tools.read_displayed_filing?.execute?.({}, {});
  assert.ok(JSON.stringify(copy).includes("请在本机查看"));
  assert.ok(JSON.stringify(copy).includes("继续关注营业收入"));
  assert.ok(!JSON.stringify(copy).includes("13.75%"));
});

test("scenario instructions are unavailable to mandate and disclosure tools", async (t) => {
  const database = createDatabase({
    connectionString: "postgresql://127.0.0.1:1/unused",
  });
  t.after(() => database.close());
  const writes = t.mock.method(database.db, "transaction", () =>
    assert.fail("unexpected mandate write")
  );
  const scenario = "每周跟踪中芯国际的毛利率，并试算 H1 调至 10%";
  const requestId = randomUUID();
  const make = (userText: string, recentUserTexts: string[] = []) =>
    createChatTools(
      database.db,
      () => assert.fail("unexpected disclosure lookup"),
      false,
      new AbortController().signal,
      { userText, requestId, recentUserTexts }
    );
  const mixed = make(scenario);
  const followup = make("每周跟踪它", ["英伟达的收入", scenario]);
  const ordinary = make("中芯国际毛利率是多少");
  const results = await Promise.all([
    mixed.create_mandate.execute?.({}, {}),
    followup.create_mandate.execute?.({}, {}),
    mixed.research_public_disclosures.execute?.(
      { issuer: "中芯国际", question: "毛利率" },
      {}
    ),
    ordinary.research_public_disclosures.execute?.(
      { issuer: "中芯国际", question: scenario },
      {}
    ),
  ]);
  assert.deepEqual(
    results.map(
      (result) => z.object({ status: z.string() }).parse(result).status
    ),
    [
      "needs_clarification",
      "issuer_needed",
      "needs_clarification",
      "needs_clarification",
    ]
  );
  assert.equal(writes.mock.callCount(), 0);
});

test("snapshot reads retain missing data and currencies without exporting an account ID or name", () => {
  const importedAt = "2026-11-30T10:00:00Z";
  const account = {
    externalId: "private:1234",
    name: "Owner 1234",
    currency: null,
    sourceAsOf: "2026-11-29",
    holdingsImported: true,
    holdings: [
      {
        symbol: "A",
        name: "Example",
        marketValue: "10.01",
        quantity: "3",
        currency: "USD",
      },
      {
        symbol: "B",
        name: null,
        marketValue: "22",
        quantity: null,
        currency: "CNY",
      },
    ],
  };
  const snapshot = {
    importedAt,
    accounts: [account, { ...account, holdings: [], holdingsImported: false }],
  };
  for (const view of ["positions", "summary"] as const) {
    const local = chatHoldings(
      { ...snapshot, source: "csv" },
      { view, offset: 0 }
    );
    assert.equal(local.status, "local_only");
    assert.deepEqual(Object.keys(local).sort(), ["message", "status"]);
    assert.ok(!JSON.stringify(local).includes("1234"));
  }
  const sum = chatHoldings(snapshot, { view: "summary", offset: 0 });
  assert.ok("knownMarketValues" in sum);
  assert.deepEqual(sum.knownMarketValues, [
    { currency: "USD", marketValue: "10.01" },
    { currency: "CNY", marketValue: "22" },
  ]);
  assert.equal(sum.totalsIncomplete, true);
  assert.equal(sum.directoryOnlyCount, 1);
  assert.ok(!JSON.stringify(sum).includes("1234"));
  const position = chatHoldings(snapshot, {
    view: "positions",
    offset: 0,
    instrument: "b",
  });
  assert.ok("positions" in position);
  assert.deepEqual(position.positions, [
    {
      accountNumber: 1,
      sourceAsOf: account.sourceAsOf,
      ...account.holdings[1],
    },
  ]);
  assert.equal(
    chatHoldings(
      { importedAt: null, accounts: [] },
      { view: "summary", offset: 0 }
    ).status,
    "never_imported"
  );
  const empty = chatHoldings(
    { importedAt, accounts: [] },
    { view: "summary", offset: 0 }
  );
  assert.ok("accountCount" in empty);
  assert.equal(empty.accountCount, 0);
});

test("a write needs a fresh owner command; prior user context resolves its subject only", () => {
  const requestId = randomUUID();
  for (const userText of [
    "帮我每周跟踪中芯国际的现金流",
    "Please track NVIDIA weekly",
    "每周核对台积电的毛利率",
    "每周帮我跟踪中芯国际的现金流是否转负。",
  ]) {
    assert.ok(permitsWrite("mandate", { userText, requestId }), userText);
  }
  for (const userText of [
    "如果我说帮我跟踪中芯国际，会怎样？",
    "怎么跟踪英伟达？",
    "跟踪中芯国际有必要吗？",
    "跟踪中芯国际的委托有哪些？",
    "每周跟踪中芯国际的委托还在运行吗？",
    "不要帮我跟踪",
    "你上次保存了什么？",
    "它呢？",
  ]) {
    const turn = {
      userText,
      recentUserTexts: ["帮我每周跟踪中芯国际"],
      requestId,
    };
    assert.equal(permitsWrite("mandate", turn), false, userText);
    assert.equal(permitsWrite("preference", turn), false, userText);
  }
  assert.equal(
    permitsWrite("mandate", { userText: "每周跟踪苹果的收入" }),
    false
  );
  assert.ok(
    permitsWrite("preference", {
      userText: "请记住我的投资原则：不要追涨。",
      requestId,
    })
  );
  assert.ok(permitsWrite("refresh", { userText: "导入持仓", requestId }));
  assert.equal(
    permitsWrite("refresh", { userText: "我什么时候导入过持仓？", requestId }),
    false
  );
  assert.ok(
    quotedPreference(
      { userText: "保存刚才的投资偏好", recentUserTexts: ["我重视现金流"] },
      "我重视现金流"
    )
  );
  assert.equal(
    quotedPreference(
      { userText: "保存我的投资偏好", recentUserTexts: ["我重视现金流"] },
      "我重视现金流"
    ),
    false
  );
  const context = {
    userText: "那就每周跟踪它",
    recentUserTexts: ["英伟达的现金流如何？"],
    requestId,
  };
  assert.deepEqual(mandateSubject(context)?.issuer, {
    source: "sec",
    issuerId: "0001045810",
  });
  assert.equal(
    mandateSubject({ ...context, userText: "每周跟踪英伟达和台积电" }),
    null
  );
  assert.equal(issuerInText("TSM，CIK 320193"), null);
  assert.equal(mandateCadence("每天上午8点"), null);
});

test("public research projects only validated PDF page links and suppresses upstream diagnostics", async (t) => {
  // Constructing the lazy pool does not open a connection. These calls only use public research.
  const database = createDatabase({
    connectionString: "postgresql://127.0.0.1:1/unused",
  });
  t.after(() => database.close());
  const current = "https://smic.cdn.shwebspace.com/uploads/current.pdf";
  const archive = "https://smic.cdn.shwebspace.com/uploads/archive.pdf";
  const controller = new AbortController();
  const tools = createChatTools(
    database.db,
    (input, signal) => {
      if (input.question === "failure") {
        throw new Error("upstream diagnostic with private addresses");
      }
      assert.deepEqual(input, {
        source: "smic",
        issuerId: "688981",
        question: "经营现金流同比",
        latestAccession: null,
      });
      assert.equal(signal, controller.signal);
      return Promise.resolve({
        findings: [
          {
            source: "smic",
            accession: "smic-2026q3-0123456789abcdef",
            form: "季度业绩公告",
            title: "3Q26",
            filedOn: "2026-11-18",
            url: current,
            summary: `来源：公告第 8 页。\n去年同期原文：[3Q25 现金流量表，第 8 页](${archive}#page=8 "smic-2025q3-cb942330012a8dc4")`,
          },
        ],
        hasMore: false,
      });
    },
    false,
    controller.signal,
    { userText: "往年的呢？" }
  );
  const run = tools.research_public_disclosures.execute;
  assert.ok(run);
  const result = await run(
    { issuer: "中芯国际", question: "经营现金流同比" },
    {}
  );
  const projected = z
    .object({
      findings: z.array(
        z.object({
          pageSources: z.array(
            z.object({ label: z.string(), href: z.string() })
          ),
        })
      ),
    })
    .parse(result);
  assert.deepEqual(projected.findings[0]?.pageSources, [
    { label: "3Q26，公告第 8 页", href: `${current}#page=8` },
    { label: "3Q25 现金流量表，第 8 页", href: `${archive}#page=8` },
  ]);
  const fail = await run({ issuer: "SMIC", question: "failure" }, {});
  assert.equal(
    z.object({ status: z.string() }).parse(fail).status,
    "unavailable"
  );
  assert.ok(!JSON.stringify(fail).includes("private addresses"));
  const missing = await run({ issuer: "AAPL", question: "revenue" }, {});
  assert.equal(
    z.object({ status: z.string() }).parse(missing).status,
    "source_unavailable"
  );
});

test("a model rewrite cannot change the issuer or reporting period of an explicit disclosure request", async (t) => {
  const database = createDatabase({
    connectionString: "postgresql://127.0.0.1:1/unused",
  });
  t.after(() => database.close());
  const calls: { issuer: string; question: string }[] = [];
  async function inspect(userText: string, issuer: string, question: string) {
    const tools = createChatTools(
      database.db,
      (input) => {
        calls.push({
          issuer: "cik" in input ? input.cik : input.issuerId,
          question: input.question,
        });
        return Promise.resolve({ findings: [], hasMore: false });
      },
      true,
      new AbortController().signal,
      { userText }
    );
    const run = tools.research_public_disclosures.execute;
    assert.ok(run);
    return await run({ issuer, question }, {});
  }
  const cash =
    "中芯国际最新一季经营现金流同比变化如何？请列出原始金额，并附上两季对应数字的原文页码链接。";
  const annual = "中芯国际今年累计经营现金流怎么样？";
  await inspect(cash, "NVDA", "过去两季经营现金流之差");
  await inspect(annual, "中芯国际", "最新单季经营现金流");
  await inspect("那台积电呢？", "TSM", "最近一期营业收入同比");
  await inspect("对比中芯国际与英伟达的毛利率", "NVDA", "英伟达最新一期毛利率");
  await inspect("不要核对毛利率", "中芯国际", "最近一期毛利率");
  await inspect("台积电不再关注库存，只看经营现金流", "TSM", "库存同比");
  const gap = await inspect("它的年度数据呢？", "中芯国际", "最新单季营收");
  assert.equal(
    z.object({ status: z.string() }).parse(gap).status,
    "period_needs_clarification"
  );
  assert.deepEqual(calls, [
    { issuer: "688981", question: cash },
    { issuer: "688981", question: annual },
    { issuer: "0001046179", question: "最近一期营业收入同比" },
    { issuer: "0001045810", question: "英伟达最新一期毛利率" },
    { issuer: "688981", question: "不要核对毛利率" },
    { issuer: "0001046179", question: "台积电不再关注库存，只看经营现金流" },
  ]);
});

test("only the current owner's explicit review condition can set a watch, separate from the main period", () => {
  const question = "每周跟踪中芯国际毛利率环比变化";
  const userText = `${question}，若经营现金流同比下降，优先复查。`;
  assert.deepEqual(mandateResearch({ userText }, userText), {
    question,
    watchMetric: "operatingCashFlow",
  });
  assert.deepEqual(
    mandateResearch(
      { userText: question, recentUserTexts: [userText] },
      question
    ),
    { question }
  );
  for (const suffix of [
    "，毛利率跌破20%时提醒我",
    "，营业收入同比下降超过5%时优先复查",
    "，若营收同比下降，不要优先复查",
  ]) {
    const text = question + suffix;
    assert.equal(mandateResearch({ userText: text }, text), null);
  }
});

test("only explicit current ledger instructions can start a THS sync or switch sources", async (t) => {
  const database = createDatabase({
    connectionString: "postgresql://127.0.0.1:1/unused",
  });
  const originalToken = process.env.MILO_CHAT_TOKEN;
  const originalUrl = process.env.MILO_WEB_URL;
  t.after(async () => {
    for (const [key, value] of [
      ["MILO_CHAT_TOKEN", originalToken],
      ["MILO_WEB_URL", originalUrl],
    ] as const) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    await database.close();
  });
  process.env.MILO_CHAT_TOKEN = randomUUID();
  process.env.MILO_WEB_URL = "http://127.0.0.1:3040";
  const sources: (string | null)[] = [];
  const intercept: typeof fetch = (_input, init) => {
    const source = new Headers(init?.headers).get("x-milo-ledger-source");
    sources.push(source);
    return Promise.resolve(
      Response.json({
        status: source === "ths" ? "snapshot_changed" : "source_required",
      })
    );
  };
  t.mock.method(globalThis, "fetch", intercept);
  const run = async (userText: string) => {
    const { execute } = createChatTools(
      database.db,
      async () => ({ findings: [], hasMore: false }),
      false,
      new AbortController().signal,
      {
        requestId: randomUUID(),
        userText,
        recentUserTexts: ["同步同花顺持仓"],
      }
    ).refresh_holdings;
    assert.ok(execute);
    return z.object({ status: z.string() }).parse(await execute({}, {})).status;
  };
  const invalid = [
    "导入 CSV 持仓",
    "更新持仓但别用同花顺",
    "更新本机持仓",
    "刷新持仓会覆盖什么？",
    "导入同花顺持仓但不要替换",
    "同步一下",
    "刷新它",
    "Refresh holdings from Excel",
    "导入交易流水到同花顺",
    "刷新同花顺持仓吗",
  ];
  assert.deepEqual(
    await Promise.all(invalid.map(run)),
    invalid.map(() => "needs_clarification")
  );
  assert.deepEqual(sources, []);
  assert.equal(await run("导入持仓"), "source_required");
  assert.equal(await run("更新我的持仓"), "source_required");
  assert.equal(await run("请导入同花顺持仓"), "snapshot_changed");
  assert.equal(await run("帮我从同花顺同步当前持仓。"), "snapshot_changed");
  assert.deepEqual(sources, [null, null, "ths", "ths"]);
  process.env.MILO_WEB_URL = "https://example.invalid";
  assert.equal(await run("同步同花顺持仓"), "unavailable");
  assert.equal(sources.length, 4);
});
