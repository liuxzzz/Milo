import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createDeepSeekChat } from "@milo/agent";
import {
  type ChatRequest,
  chatRequestSchema,
  type LedgerAccountList,
} from "@milo/contracts";
import { answerFromSnapshot } from "./holdings-reply.js";

const snapshot: LedgerAccountList = {
  source: "ths",
  importedAt: "2026-10-23T08:45:00Z",
  accounts: [
    {
      externalId: "fund_key:private-id",
      name: "private-name",
      sourceAsOf: "2026-10-22",
      holdingsImported: true,
      currency: "CNY",
      holdings: [
        {
          name: "样例甲",
          symbol: "AAA",
          quantity: "10",
          costPrice: "88.1234567",
          marketValue: "30",
          currency: "CNY",
        },
        {
          name: "样例乙",
          symbol: "BBB",
          quantity: "40",
          marketValue: "170",
          currency: "CNY",
        },
        {
          name: "样例丙",
          symbol: "CCC",
          quantity: "5",
          marketValue: "3",
          currency: "USD",
        },
      ],
    },
  ],
};

const ask = (content: string): ChatRequest => ({
  holdingsOnly: true,
  messages: [{ role: "user", content }],
});

const windowQuestions = [
  "L1",
  "D1",
  "查看 d2",
  "把这两段的买卖流水列出来",
  "11月30日到12月4日的交易流水",
  "上周清仓记录",
  "这笔的费用呢",
  "当时的备注",
];
const trendQuestions = [
  "最近三个月，哪些股票持续拖累我的收益，哪些股票正在改善？",
  "最近三个完整月",
  "近 12 周",
  "过去三年",
  "最近 6 个完整月",
  "近十二个月",
  "R1",
  "R1 第2期的交易流水",
  "只看持续拖累的",
  "改善的呢",
];
const trendDateQuestions = [
  "末期的仓位变化",
  "首期的仓位",
  "最后一期的仓位",
  "十二月十四日、十五日和十六日",
  "12月14日、15日和16日的仓位",
  "12月14号、15号和16号",
  "账户1的000101末期持仓数量从1357变成732，仓位变化多少？",
];
const trendFilterQuestions = [
  "哪些股票的亏损越来越少？",
  "只看亏损收窄的",
  "哪些股票亏损在变少？",
  "每月都有收益的股票",
  "每月均有收益的股票",
  "哪些股票每个月都赚？",
  "哪些股票每个季度都亏？",
  "哪些股票盈利变小？",
  "哪些股票亏损在增大？",
  "哪些股票亏损缩减？",
  "哪些股票赚得少？",
];

test("the selected DeepSeek model sees only a read-only holdings tool and anonymous, currency-specific evidence", async (t) => {
  const requests: string[] = [];
  const conversation = createDeepSeekChat(
    { apiKey: "fixture", model: "selected-fixture" },
    (_url, init) => {
      const body = String(init?.body);
      requests.push(body);
      const view = ["summary", "positions"].at(requests.length - 1);
      const message = view
        ? {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: `fixture-${view}`,
                type: "function",
                function: {
                  name: "read_holdings",
                  arguments: JSON.stringify({ view }),
                },
              },
            ],
          }
        : { role: "assistant", content: "样例甲的人民币持仓占比为 15%。" };
      return Promise.resolve(
        Response.json({
          id: "mock",
          object: "chat.completion",
          created: 1,
          model: "selected-fixture",
          choices: [
            { index: 0, finish_reason: view ? "tool_calls" : "stop", message },
          ],
        })
      );
    }
  );
  t.after(() => conversation.close());
  const reply = await answerFromSnapshot(
    {
      holdingsOnly: true,
      messages: [
        { role: "user", content: "只看我持有的股票" },
        { role: "assistant", content: "已选择股票" },
        { role: "user", content: "那 13.75% 呢" },
        { role: "assistant", content: "调仓试算结果，样例甲剩余 1375 元。" },
        { role: "user", content: "9月和11月的盈亏，9月亏了1357元" },
        { role: "assistant", content: "仅凭当前持仓缺少历史成交和资金流水" },
        { role: "user", content: "B1 同期有没有加仓？" },
        { role: "assistant", content: "复盘编号仅供本机查询" },
        ...windowQuestions.flatMap((content) => [
          { role: "user" as const, content },
          { role: "assistant" as const, content: "已在本机拦截区间追问" },
        ]),
        { role: "user", content: "private-name 的市值与明细，编号 private-id" },
      ],
    },
    new AbortController().signal,
    conversation,
    snapshot
  );
  assert.equal(reply.text, "样例甲的人民币持仓占比为 15%。");
  assert.equal(requests.length, 3);
  for (const text of requests) {
    const data = JSON.parse(text);
    assert.equal(data.model, "selected-fixture");
    assert.equal(data.tools.length, 1);
    assert.equal(data.tools[0].function.name, "read_holdings");
    assert.ok(!text.includes("private-"));
    assert.ok(!text.includes("88.1234567"));
    assert.ok(!text.includes("read_review_queue"));
    assert.ok(!text.includes("1357元"));
    assert.ok(!text.includes("缺少历史成交和资金流水"));
    assert.ok(!text.includes("B1 同期"));
    assert.ok(!text.includes("复盘编号仅供本机查询"));
    assert.ok(!text.includes("已在本机拦截区间追问"));
    assert.ok(!text.includes("1375 元"));
    assert.deepEqual(
      data.messages.flatMap((m: { role: string; content: unknown }) =>
        m.role === "user" ? [m.content] : []
      ),
      ["只看我持有的股票", "账户 1 的市值与明细，编号 账户 1"]
    );
  }
  assert.ok(requests[0]?.includes("只看我持有的股票"));
  assert.ok(requests[0]?.includes("已选择股票"));
  assert.ok(requests[0]?.includes("账户 1"));
  assert.ok(!requests[0]?.includes("样例甲"));
  const evidence = requests.at(-1)?.replaceAll('\\"', '"');
  assert.ok(evidence?.includes("2026-10-22"));
  assert.ok(evidence?.includes('"currency":"CNY","marketValue":"200"'));
  assert.ok(evidence?.includes('"currency":"USD","marketValue":"3"'));
  assert.ok(evidence?.includes('"weightPercent":"15.00"'));
  assert.ok(evidence?.includes('"weightPercent":"85.00"'));
});

test("comparison questions and numbered follow-ups stay local in holdings mode", async () => {
  const { signal } = new AbortController();
  const never = {
    replyToHoldings: () => assert.fail("private question reached a model"),
  };
  const questions = [
    "比较本周和上周000101的收益归因",
    "这周和上周比，哪些股票从赚钱变成亏钱？",
    "10 月与 11 月持仓变化",
    "2026-09-01至2026-09-16 VS 2026-10-01至2026-10-16",
    "上个季度与本季度谁拖累了我",
    "去年和今年",
    "和上周比呢",
    "扭亏的呢",
    "B1",
    "B2 同期有没有加仓？",
    "看看 b3 的持股数量",
    "P1 的余量",
    "C1-1",
    "T3 这笔费用呢",
    ...windowQuestions,
    ...trendQuestions,
    ...trendDateQuestions,
    ...trendFilterQuestions,
    "最近三周",
    "近7天逐日趋势",
    "最近三个完整自然月",
    "最近五个交易日",
    "九月、十月和十一月的收益",
    "二〇二三年、二〇二四年、二〇二五年",
    "前天、昨天、今天",
    "逐期下降的股票",
    "只看逐月回升的",
    "每期都有盈利吗",
    "持续向好的呢",
    "近 3 年",
    "过去两个完整季度",
    "第十二期呢",
    "查看 r12",
    "只看持续正贡献的",
    "持续亏损的呢",
    "正在改善的有哪些",
    "查看 L2 的费用和备注",
    "L0",
    "D123456789",
    "上周的交割单",
    "返回交易列表",
    "手续费呢",
    "备注呢",
    "上周买入的明细",
    "只看前期的卖出",
    "这段时间的平仓记录",
    "#1-3 的备注",
    "这只股票上周加仓了吗",
    "样例甲当前的持仓成本",
    "样例乙成本价",
  ];
  await Promise.all(
    questions.map(async (q) => {
      const reply = await answerFromSnapshot(ask(q), signal, never, snapshot);
      assert.ok(reply.text.includes("本机复盘"), q);
    })
  );
});

async function verifyProviderIsolation(
  t: TestContext,
  questions: string[],
  topic?: string
) {
  const sent: string[] = [];
  const conversation = createDeepSeekChat(
    { apiKey: "fixture", model: "selected-fixture" },
    (_url, init) => {
      sent.push(String(init?.body));
      return Promise.resolve(
        Response.json({
          id: "mock",
          object: "chat.completion",
          created: 1,
          model: "selected-fixture",
          choices: [
            {
              index: 0,
              finish_reason: "stop",
              message: { role: "assistant", content: "fixture" },
            },
          ],
        })
      );
    }
  );
  t.after(() => conversation.close());
  const { signal } = new AbortController();
  const messages: ChatRequest["messages"] = [];
  async function send(content: string) {
    messages.push({ role: "user", content });
    const request = chatRequestSchema.parse({
      holdingsOnly: true,
      messages,
    });
    const answer = await answerFromSnapshot(
      request,
      signal,
      conversation,
      snapshot
    );
    messages.push({ role: "assistant", content: answer.text });
    return answer;
  }
  for (const q of questions) {
    // biome-ignore lint/performance/noAwaitInLoops: each turn replays the preceding real local response.
    const answer = await send(q);
    assert.equal(sent.length, 0, q);
    assert.ok(answer.text.includes("本机复盘"), q);
    if (topic) {
      assert.ok(answer.text.includes(topic), q);
    }
  }
  const current = "今天我持有的股票市值占比是多少？";
  await send(current);
  assert.equal(sent.length, 1);
  const [request] = sent;
  assert.ok(request);
  const { messages: payload } = JSON.parse(request);
  assert.deepEqual(
    payload.filter((m: { role: string }) => m.role !== "system"),
    [{ role: "user", content: current }]
  );
}

test("local period questions stay out of both the current and the next provider request", (t) =>
  verifyProviderIsolation(t, [
    "9月24日到30日的000101收益",
    "这周主要赚在哪？",
    "上周的000101我亏损1357元吗？",
    "11 月 1 日至 7 日的000101收益",
    "近7天谁拖累了我",
    "2026-09-24 至 09-30 的贡献",
    "本季度哪些股票盈利",
    "上个月最高收益是多少？",
    "所选月收益",
  ]));

test("trend follow-ups stay out of both the current and the next provider request", (t) =>
  verifyProviderIsolation(t, trendQuestions));

test("trend period references and date lists stay out of provider history", (t) =>
  verifyProviderIsolation(t, trendDateQuestions));

test("profit and loss trend filters stay out of provider history", (t) =>
  verifyProviderIsolation(t, trendFilterQuestions));

test("trade timelines stay local before and after a switch to current holdings", (t) =>
  verifyProviderIsolation(
    t,
    [
      "交易时间线",
      "交易时间轴",
      "账户1 000101 的交易时间线",
      "从建仓到清仓",
      "这只股票的交易全程",
      "整个持有期",
      "持有期复盘",
      "返回时间线",
      "回到交易时间轴",
      "Show my transaction timeline",
      "trading time line",
    ],
    "交易时间线"
  ));

test("timeline references and detail follow-ups never enter holdings prompts", (t) =>
  verifyProviderIsolation(
    t,
    [
      "查看 #1-1",
      "账户1#1-2",
      "＃１－２",
      "C1-1",
      "C2 - 3",
      "L2 的详情",
      "D3",
      "T1",
      "t17171717",
      "T3 还剩多少股？",
      "这笔的手续费和备注",
    ],
    "交易时间线"
  ));

test("calendar views and dated actions stay out of provider requests and history", (t) =>
  verifyProviderIsolation(t, [
    "盈亏日历",
    "收益日历",
    "每日日历",
    "每日盈亏",
    "逐日收益",
    "上个月日历",
    "返回日历",
    "账户1 2026-12-03 的收益归因",
    "账户1 2026-12-03 的交易流水",
  ]));

test("day rankings and follow-ups stay out of provider requests and history", (t) =>
  verifyProviderIsolation(t, [
    "当日流水",
    "那天交易",
    "当天有哪些交易？",
    "几号亏最多",
    "最亏的一天",
    "最佳盈利日",
    "最大亏损日",
    "哪天收益最高？",
    "3 号账户1的收益有1357元吗？",
    "账户1每天的收益",
    "按日查看净值",
  ]));

test("return curves and drawdowns stay out of provider requests and history", (t) =>
  verifyProviderIsolation(t, [
    "账户1最大回撤是多少",
    "账号2 最大 回 撤 多大",
    "最近三个月的收益曲线",
    "看看我的净值走势",
    "净值指数的曲线",
    "返回曲线",
    "What was the maximum drawdown on account 1?",
    "账户1 max drawdown 13.57% 是哪天？",
    "MaxDrawdown",
    "peak-to-trough decline",
    "Show my NAV chart",
  ]));

test("drawdown abbreviations and mixed-language questions stay local", (t) =>
  verifyProviderIsolation(t, [
    "账户1的 MDD 是多少",
    "MDD?",
    "What is my max DD?",
    "资金曲线",
    "Can I see my equity curve?",
    "What was the largest draw-down?",
  ]));

test("drawdown dates and recovery stay out of provider requests and history", (t) =>
  verifyProviderIsolation(t, [
    "账户1 谷底当天的盈亏日历",
    "峰值当天的盈亏日历",
    "峰谷分别是哪几天？",
    "谷底是哪一天",
    "从哪天开始跌的",
    "什么时候开始下跌的？",
  ]));

test("short recovery follow-ups do not leak into the next holdings prompt", (t) =>
  verifyProviderIsolation(t, [
    "恢复前高了吗",
    "修复到之前的高点用了多久",
    "前高何时修复的？",
    "什么时候重回峰值？",
    "恢复了吗？",
    "恢复日的收益归因",
    "收复日是哪天？",
    "多久才恢复？",
    "这次净值变化如何",
  ]));

test("drawdown causes and account activity stay out of provider requests and history", (t) =>
  verifyProviderIsolation(t, [
    "回撤期间哪些股票拖累了我",
    "期间主要是哪几只股票造成的",
    "这个期间的下跌是哪些基金导致的？",
    "我当时做了哪些操作",
    "那段时间做了什么操作？",
    "回撤期间的交易流水",
    "那段时间的交易流水",
    "那段时间的收益",
    "期间有哪些交易？",
  ]));

test("position change charts and navigation stay out of current and later holdings prompts", (t) =>
  verifyProviderIsolation(
    t,
    [
      "仓位变化图",
      "仓位图",
      "从哪天到哪天的仓位变动",
      "持仓变化图",
      "仓位变化拆分",
      "查看仓位变化图",
      "返回仓位图",
      "P1 的仓位变化",
      "B1 的同期仓位变化图",
      "这只股票的仓位增加了多少？",
      "仓 位 变 化 图",
    ],
    "仓位变化图"
  ));

test("position effects and balance changes never reach the provider", (t) =>
  verifyProviderIsolation(
    t,
    [
      "单位市值变化",
      "主动买入和股价各影响多少",
      "账户总资产影响了多少个百分点",
      "仓位增加是主动买入还是市价变化",
      "数量变化贡献了多少？",
      "股价和总资产分别影响了几个百分点？",
      "按持仓数量和单位市值拆分变化",
      "期初仓位和期末仓位",
      "这只的持股数量变了多少",
      "总资产的变动对持仓权重有什么影响",
      "Show me my position changes",
    ],
    "仓位变化图"
  ));

test("position chart labels and P references direct users back to local review", (t) =>
  verifyProviderIsolation(
    t,
    [
      "P1",
      "查看 Ｐ２",
      "数量影响",
      "总资产分母",
      "分母变化",
      "这周持仓市值上涨了多少",
      "这只股票的价格变化",
      "上周加过仓吗",
      "Show me my position chart",
    ],
    "仓位变化图"
  ));

test("personal memory stays local even when a request mentions trading or filings", (t) =>
  verifyProviderIsolation(
    t,
    [
      "我的记忆",
      "你记得我什么？",
      "我的研究标准",
      "请记住我只在财报披露后买入",
      "我的投资期限是 15 年",
      "我有哪些投资原则",
      "单只持仓占比不超过20%",
      "纠正第２条原则",
      "Ｍ１ 改成先看公告",
      "Forget my investment preferences",
      "清除投资期限",
    ],
    "个人记忆"
  ));

test("goals and per-account risk edits stay private across ordinary holdings turns", (t) =>
  verifyProviderIsolation(
    t,
    [
      "把风险偏好改成每个账户最大回撤不超过15%",
      "我的投资目标是十年后退休",
      "单账户最大回撤不超过 7.5%",
      "what are my financial goals?",
      "my risk tolerance is low",
      "将我的理财目标改为长期年化5%",
      "我能承受的最大回撤是多少",
    ],
    "个人记忆"
  ));

test("personal trade limits stay in memory management across holdings turns", (t) =>
  verifyProviderIsolation(
    t,
    [
      "每天交易不超过3笔",
      "每月交易不超过10笔",
      "同一证券同日不双向交易",
      "记住避免频繁交易",
    ],
    "个人记忆"
  ));

test("trading habits and principle deviations stay local across holdings turns", (t) =>
  verifyProviderIsolation(
    t,
    [
      "操作习惯",
      "我的交易习惯如何",
      "交易频率",
      "我最近是不是频繁交易",
      "反复交易",
      "同日双向",
      "哪些操作偏离了我的投资原则",
      "原则偏差",
      "我的操作符合投资原则吗",
      "G1",
      "Ｅ２ 费用",
    ],
    "已同步的月份"
  ));

test("filings and F references stay out of current and later holdings prompts", (t) =>
  verifyProviderIsolation(
    t,
    [
      "持仓财报",
      "H1 的财报",
      "查看 Ｈ２ 的财 报",
      "F1",
      "查看 f2 当时的问题",
      "Ｆ３ 的原文",
      "F 12 的持仓变化",
      "返回持仓财报",
      "这家公司的最新披露",
      "样例甲的三季报",
      "上次公告的原文呢？",
    ],
    "输入框下方的「持仓分布」"
  ));

test("private mandates, decisions and investment theses stay out of provider history", (t) =>
  verifyProviderIsolation(
    t,
    [
      "这家公司的投资理由",
      "我的持有理由是现金流稳定",
      "我的投资逻辑呢？",
      "H1 的跟踪委托",
      "这家公司的跟踪问题是什么？",
      "我当时的投资判断",
      "这次的复查问题",
      "Show my SEC filings",
      "What is my investment thesis for this holding?",
      "Check my latest disclosures",
      "Show me its annual report",
    ],
    "持仓财报"
  ));

test("company tracking actions never reach the provider or its later history", (t) =>
  verifyProviderIsolation(
    t,
    [
      "刷新财报",
      "这家公司的跟踪情况",
      "中芯国际的研究问题",
      "H1 的委托",
      "H2 的跟踪记录",
      "帮我跟踪这家公司",
      "目前有哪些公司待判断？",
    ],
    "输入框下方的「持仓分布」"
  ));

test("allocation scenarios and their follow-ups never reach holdings prompts", (t) =>
  verifyProviderIsolation(
    t,
    [
      "试算 H1 调至 10%",
      "试算 Ｈ１ 调至 １０％",
      "假设把中芯国际降到10%",
      "再调至5%",
      "调仓试算",
      "试算 H1 调至 10%，再看持仓财报",
      "那 13.75% 会怎样？",
      "试算 H1 剩余市值 10000 元",
      "假设中芯国际仓位为10%",
      "每周跟踪中芯国际，试算 H1",
    ],
    "输入框下方的「持仓分布」"
  ));

test("scenario guidance precedes missing snapshot and model errors", async () => {
  const answer = await answerFromSnapshot(
    ask("试算 H1 调至 10%"),
    new AbortController().signal,
    undefined,
    { ...snapshot, importedAt: null, accounts: [] }
  );
  assert.ok(answer.text.includes("输入框下方的「持仓分布」"));
  assert.ok(!answer.text.includes("10%"));
});

test("filing questions point to the local allocation view without a month or model", async () => {
  const answer = await answerFromSnapshot(
    ask("H1 的财报"),
    new AbortController().signal,
    undefined,
    { ...snapshot, accounts: [] }
  );
  assert.ok(answer.text.includes("输入框下方的「持仓分布」，再点「持仓财报」"));
  assert.ok(!answer.text.includes("选择月份"));
});

test("a habit reference needs a local month even without a snapshot or model", async () => {
  const answer = await answerFromSnapshot(
    ask("G2 的交易频率"),
    new AbortController().signal,
    undefined,
    { ...snapshot, importedAt: null, accounts: [] }
  );
  assert.ok(answer.text.includes("已同步的月份"));
  assert.ok(answer.text.includes("操作习惯"));
});

test("an empty current snapshot still directs historical position questions to local review", async () => {
  const answer = await answerFromSnapshot(
    ask("仓位变化图"),
    new AbortController().signal,
    undefined,
    { ...snapshot, accounts: [] }
  );
  assert.ok(
    answer.text.includes("本机复盘") && answer.text.includes("仓位变化图")
  );
});

test("current holdings, instrument comparisons and market value weights remain available", async () => {
  const { signal } = new AbortController();
  const questions = [
    "我的持仓有哪些",
    "比较账户1和账户2的市值占比",
    "对比样例甲和样例乙的市值",
    "今天比亚迪的市值占比",
    "今日持仓市值是多少？",
    "固定收益基金在今天持仓中的占比",
    "今天高收益债券的持仓市值",
    "00700.HK 和 600519 的持仓数量",
    "下一页",
    "PLTR 和 AMD 的持仓市值占比",
    "CR1 和 R1A 的市值比较",
    "按交易所列出当前持仓",
    "今天按交易所列出股票市值占比",
    "当日交易型基金的持仓占比",
    "当日固定收益基金的市值是多少？",
    "今天可交易的股票占持仓多少？",
    "每只股票在哪个交易所？",
    "我持有几只股票，每只占比多少？",
    "恢复查看全部持仓",
    "我的持仓集中度主要由哪几只股票造成？",
    "比较两只固定收益基金的市值",
    "当前高收益债券在我账户中占比多少？",
    "目前高科技股的持仓市值",
    "当前持有的净值型理财有哪些？",
    "PEAK 和 AMD 的持仓占比",
    "MDD 和 AMD 的持仓市值",
    "How concentrated are my equity holdings?",
    "现在我的股票市值和持仓数量是多少？",
    "持仓快照的更新时间是什么时候？",
    "AT1 和 T1A 的持仓市值占比",
    "只看本页第二只股票",
    "What is the latest timestamp on these holdings?",
    "我现在的仓位是多少？",
    "按账户拆分我当前的持仓",
    "我的持仓分布如何，前三大仓位占多少？",
    "按市值列出股票的数量和仓位",
    "持仓里主动基金占比是多少？",
    "当前持股数量和市值分别是多少？",
    "仓位占比是怎么算的？",
    "What are my current position weights?",
    "对比 P1A 和 XP1 的持仓数量",
    "F1A、XF1 和 ETF1 的持仓市值",
    "H1 的市值占比",
    "跟踪沪深300的基金占比多少？",
    "我持有的 SEC 和 F 各有多少股？",
    "我持有的 M1A 和 XM1 各占多少？",
    "比较 G1A、AG1、XE2 和 E2F 的持仓占比",
    "哪些单只持仓占比不超过20%？",
  ];
  await Promise.all(
    questions.map(async (q) => {
      const calls: ChatRequest["messages"][] = [];
      const conversation = {
        replyToHoldings: (messages: ChatRequest["messages"]) => {
          calls.push(messages);
          return Promise.resolve({ text: "fixture" });
        },
      };
      await answerFromSnapshot(ask(q), signal, conversation, snapshot);
      assert.deepEqual(calls, [ask(q).messages], q);
    })
  );
});

test("CSV, absent snapshots and unavailable transaction history never reach a model", async () => {
  let calls = 0;
  const conversation = {
    replyToHoldings: () => {
      calls += 1;
      return Promise.resolve({ text: "unverified" });
    },
  };
  const { signal } = new AbortController();
  const responses = await Promise.all(
    [
      { ...snapshot, source: "csv" as const },
      { ...snapshot, importedAt: null },
      { ...snapshot, accounts: [] },
    ].map((source) =>
      answerFromSnapshot(ask("我的持仓"), signal, conversation, source)
    )
  );
  assert.ok(responses.every(({ text }) => text.includes("同花顺")));
  const gain = await answerFromSnapshot(
    ask("最近一笔成交赚了多少"),
    signal,
    conversation,
    snapshot
  );
  assert.ok(gain.text.includes("缺少历史成交"));
  assert.equal(calls, 0);
  const ungrounded = await answerFromSnapshot(
    ask("持仓明细"),
    signal,
    conversation,
    snapshot
  );
  assert.ok(!ungrounded.text.includes("unverified"));
  assert.equal(calls, 1);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    answerFromSnapshot(
      ask("持仓明细"),
      controller.signal,
      conversation,
      snapshot
    ),
    { name: "AbortError" }
  );
  assert.equal(calls, 1);
});

test("daily review commands and previous answers cannot reach the holdings model", (t) =>
  verifyProviderIsolation(
    t,
    [
      "开启每日复盘",
      "每天帮我复盘昨天的交易",
      "订阅交易日报",
      "关闭日报提醒",
      "把日报提醒关掉",
      "看看昨天日报中本金100000和现金60000",
      "daily portfolio digest",
    ],
    "定期复盘"
  ));

test("periodic review commands and previous answers cannot reach the holdings model", (t) =>
  verifyProviderIsolation(
    t,
    [
      "每周帮我复盘上周的交易",
      "定期复盘",
      "取消每月复盘",
      "订阅交易周报",
      "weekly portfolio digest",
    ],
    "定期复盘"
  ));

test("hold scenarios stay off the holdings provider", (t) =>
  verifyProviderIsolation(
    t,
    [
      "如果当时没卖呢？",
      "假如当时没卖 #1-3，估值日 2026-12-16，按原币单价 13.5",
      "没有卖出中芯国际会怎样",
      "我卖飞了吗？",
    ],
    "交易时间线"
  ));

test("diagnosis and its evidence do not enter holdings prompts", (t) =>
  verifyProviderIsolation(
    t,
    [
      "综合复盘",
      "帮我全面分析最近亏损的原因，并找出我的决策问题",
      "复盘依据 · 账户1的收益归因",
      "我上个月为什么亏了钱",
      "帮我复盘一下上个月的所有交易，看看哪些操作有问题。",
      "Explain my recent portfolio losses",
    ],
    "综合复盘"
  ));

test("trade style and past decisions remain local across later successful holdings prompts", (t) =>
  verifyProviderIsolation(
    t,
    [
      "交易风格",
      "根据我过去一年的交易，分析一下我的投资风格",
      "回顾过去的投资决策",
      "分析操作风格",
      "Analyze my trading style over the past year",
    ],
    "已同步的月份"
  ));

test("price timing requests and evidence stay out of subsequent holdings model history", (t) =>
  verifyProviderIsolation(
    t,
    [
      "追涨杀跌",
      "我是不是经常追高？",
      "我上个月有没有跌后卖出？",
      "全面分析一下我的交易时机",
      "Do I chase rallies and panic sell?",
      "review my trading timing",
    ],
    "已同步的月份"
  ));

test("holding watch settings and notifications do not enter model requests", (t) =>
  verifyProviderIsolation(
    t,
    [
      "持仓变化提醒",
      "请关闭我的仓位变动提醒",
      "持仓变化的时候通知我",
      "monitor holdings changes",
    ],
    "定期复盘"
  ));
