import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type ChatResponse,
  chatRequestSchema,
  chatResponseSchema,
  conversationTurnSchema,
  formatRedemptionQuestion,
  type RedemptionTerms,
  type StoredThsMonth,
  type ThsHistoryAccount,
  thsMonthSchema,
} from "@milo/contracts";
import { localReview } from "./local-review.js";

const terms: RedemptionTerms = {
  startMonth: "2026-10",
  navDate: "2026-11-26",
  nav: "1.2000",
  validFrom: "2026-01-01",
  validThrough: "2026-12-31",
  tiers: [
    { days: 0, rate: "1.5" },
    { days: 7, rate: "0.5" },
    { days: 30, rate: "0.25" },
  ],
  fee: "6.00",
  net: "1194.00",
};
const current = "#1-1";
const confirm = formatRedemptionQuestion(current, terms);
const question = "最近一笔赎回的费用";
const range = "10月到11月的基金交易流水";
const compare = "10月和11月的赎回流水";
const again = "这笔赎回费是多少";
function fill(date: string, operation: string, quantity: string) {
  return {
    date,
    operation,
    quantity,
    symbol: "008765",
    name: "海岸指数基金",
    price: null,
    cost: null,
    note: null,
    amount: "1200.00",
    fee: null,
  };
}
const empty: ThsHistoryAccount = {
  name: "private-stock",
  externalId: "manual_id:private-stock",
  kind: "stock",
  currency: "CNY",
  transactions: [],
  sourceAsOf: null,
  profit: null,
  cleared: [],
  cash: null,
  daily: [],
};
function fund(
  transactions: ThsHistoryAccount["transactions"],
  security = {
    symbol: "008765",
    name: "海岸指数基金",
    type: "fund",
    market: "OTC",
  }
): ThsHistoryAccount {
  const items = [{ ...security, profit: null }];
  return {
    ...empty,
    name: "private-fund",
    externalId: "fund:private-fund",
    kind: "fund",
    transactions,
    cleared: null,
    attribution: {
      total: null,
      items,
      days: transactions.map(({ date }) => ({ date, items, profit: null })),
    },
  };
}
function month(through: string, accounts: ThsHistoryAccount[]): StoredThsMonth {
  return {
    ...thsMonthSchema.parse({ month: through.slice(0, 7), through, accounts }),
    revision: randomUUID(),
    importedAt: `${through}T09:00:00Z`,
  };
}
const early = fund([
  fill("2026-10-26", "赎回", "200"),
  fill("2026-10-12", "申购", "1000"),
]);
const late = fund([
  fill("2026-11-27", "赎回", "1000"),
  fill("2026-11-24", "申购", "500"),
]);
const oct = month("2026-10-31", [empty, early]);
const nov = month("2026-11-30", [late, empty]);
const source = [oct, nov];
const never = () =>
  assert.fail("must not access a model, CSV, profile or live holdings");
const privateInfo = /private-|manual_id:|fund:/u;
async function ask(
  q: string,
  prior?: ChatResponse,
  months = source,
  anchor = nov
) {
  const request = chatRequestSchema.parse({
    local: true,
    historyMonth: anchor.month,
    review: prior?.review,
    messages: [{ role: "user", content: q }],
  });
  const answer = chatResponseSchema.parse(
    await localReview(
      request,
      {
        history: async () => anchor,
        historyRange: async (a, b) =>
          months.filter((m) => m.month >= a && m.month <= b),
        plan: never,
        journal: never,
        profile: never,
        snapshots: never,
        positionSnapshots: never,
      },
      new AbortController().signal,
      "2026-12-19"
    )
  );
  assert.doesNotMatch(JSON.stringify(answer), privateInfo);
  conversationTurnSchema.parse({
    review: answer.review,
    timeline: answer.timeline,
    id: randomUUID(),
    question: q,
    local: true,
    historyMonth: anchor.month,
    answer: answer.text,
  });
  return answer;
}
function has(answer: ChatResponse, ...parts: string[]) {
  for (const part of parts) {
    assert.ok(
      answer.text.includes(part),
      `${part} missing from ${answer.text}`
    );
  }
}
function saved(answer: ChatResponse) {
  const r = answer.review;
  assert.ok(
    r?.kind === "ths" && r.redemption && "terms" in r.redemption,
    answer.text
  );
  return r.redemption;
}
function verify(answer: ChatResponse, ref: string) {
  has(
    answer,
    "试算赎回费 6.00 元",
    "预计到账 1194.00 元",
    "实收费 6.00 元（与试算一致）",
    "实到账 1194.00 元（与试算一致）",
    "净值日为 2026-11-26",
    "剩余 300 份",
    "2026-10-12 #2-2 · 本次用 800 份，持有 46 天，费率 0.25%，费用 2.40 元",
    "2026-11-24 #1-2 · 本次用 200 份，持有 3 天，费率 1.5%，费用 3.60 元"
  );
  assert.equal(answer.timeline?.selected, ref);
  assert.equal(saved(answer).ref, ref);
  assert.deepEqual(saved(answer).history.versions, [
    oct.revision,
    nov.revision,
  ]);
  assert.ok(!JSON.stringify(answer.review).includes("1200.00"));
}
test("direct redemption and monthly drilldown allow a confirmed FIFO estimate and follow-ups", async () => {
  const page = await ask("交易时间线");
  await Promise.all(
    [question, "#1-1 赎回费", current].map(async (q) => {
      const item = await ask(q, q === question ? undefined : page);
      has(
        item,
        "确认日 2026-11-27",
        "费用 未提供",
        "无法从流水金额倒推",
        "试算赎回费"
      );
      assert.equal(item.timeline?.selected, current);
      const first = await ask(again, item);
      assert.equal(first.timeline?.selected, current);
      has(await ask("这笔的持有期", first), "试算赎回费");
      const calculated = await ask(confirm, first);
      verify(calculated, current);
      await Promise.all(
        [
          again,
          "持有了几天",
          "按批次明细",
          "还剩多少份",
          "到账差额",
          "这笔的费用",
          "这笔的手续费",
          "这笔的持有期",
          "赎回后还剩多少份",
          "剩余份额",
          "实际到账",
        ].map(async (follow) => verify(await ask(follow, calculated), current))
      );
      const back = await ask("返回时间线", calculated);
      assert.equal(back.timeline?.selected, undefined);
      assert.deepEqual(back.timeline?.items, page.timeline?.items);
      const other = await ask("#1-2", calculated);
      has(other, "申购");
      assert.ok(!other.text.includes("试算赎回费"));
      assert.ok(!JSON.stringify(other.review).includes("1194"));
    })
  );
});
test("window and comparison references remain tied to the monthly source, with separate versions for the earlier purchases", async () => {
  await Promise.all(
    [range, compare, "11月24日到11月27日的交易流水"].map(async (q) => {
      const page = await ask(q);
      assert.equal(page.timeline?.kind, "window", page.text);
      const first = await ask("L1 赎回费", page);
      has(first, "流水 L1", "原月报 2026-11 · 流水 #1-1", "试算赎回费");
      const calc = await ask(
        formatRedemptionQuestion("L1", terms),
        await ask(again, first)
      );
      verify(calc, "L1");
      verify(await ask("按批次明细", calc), "L1");
      const back = await ask("返回时间线", calc);
      assert.deepEqual(back.timeline, page.timeline);
      assert.ok(!JSON.stringify(back.review).includes("1194"));
      const stale = await ask(again, calc, [
        { ...oct, revision: randomUUID() },
        nov,
      ]);
      has(stale, "更新");
      assert.ok(!stale.review);
    })
  );
});
test("an old month changing invalidates a monthly follow-up, a new quote uses revised purchases", async () => {
  const item = await ask(question);
  const calc = await ask(confirm, item);
  const revised = month(oct.through, [
    empty,
    fund([
      fill("2026-10-26", "赎回", "200"),
      fill("2026-10-12", "申购", "1100"),
    ]),
  ]);
  await Promise.all(
    [again, confirm, "按批次明细", "下一页"].map(async (q) => {
      const reply = await ask(q, calc, [revised, nov]);
      has(reply, "月报已更新");
      assert.ok(!reply.review);
    })
  );
  const fresh = await ask(confirm, await ask(question), [revised, nov]);
  has(
    fresh,
    "试算赎回费 4.50 元",
    "剩余 400 份",
    "试算比凭证少 1.50 元",
    "试算比凭证多 1.50 元"
  );
  has(
    await ask(again, calc, source, { ...nov, revision: randomUUID() }),
    "月报已更新"
  );
});
test("receipts cannot change the selected reference, force dates or reuse terms after edits", async () => {
  const item = await ask(question);
  const calc = await ask(confirm, item);
  await Promise.all(
    [
      `${confirm}再多算一点`,
      confirm.replace(current, "L1"),
      confirm.replace(current, "#1-2"),
      confirm.replace("0天起", "1天起"),
      confirm.replace("2026-11-26", "2026-11-28"),
      "请核对账户2的这笔赎回费",
      "另一只基金赎回费",
      "L2 赎回费",
    ].map(async (q) => {
      const answer = await ask(q, calc);
      assert.ok(!answer.text.includes("预计到账"), answer.text);
    })
  );
  has(await ask(confirm), "选定一笔");
  has(await ask(confirm, await ask("交易时间线")), "选定一笔");
  has(await ask(confirm, item, [nov]), "缺少完整月报");
  has(
    await ask(
      formatRedemptionQuestion(current, { ...terms, startMonth: "2026-11" }),
      item
    ),
    "超过当时可用份额"
  );
  const edited = await ask(
    formatRedemptionQuestion(current, {
      ...terms,
      tiers: [{ days: 0, rate: "0" }],
      fee: undefined,
      net: undefined,
    }),
    calc
  );
  has(edited, "试算赎回费 0.00 元", "实收费未提供", "实到账未提供");
  assert.equal(
    chatRequestSchema.safeParse({
      messages: [{ role: "user", content: again }],
      review: calc.review,
    }).success,
    false
  );
  assert.equal(
    chatResponseSchema.safeParse({
      ...calc,
      review: { ...calc.review, redemption: { ...saved(calc), ref: "#1-2" } },
    }).success,
    false
  );
});
test("monthly entries beyond the first page and seven purchase lots use independent pages", async () => {
  const transactions = [
    ...Array.from({ length: 7 }, (_, i) =>
      fill(`2026-11-${22 + i}`, "申购", "50")
    ),
    fill("2026-11-20", "赎回", "700"),
    ...Array.from({ length: 7 }, (_, i) =>
      fill(`2026-11-0${i + 1}`, "申购", "100")
    ),
  ];
  const data = month(nov.through, [fund(transactions)]);
  const run = (q: string, prior?: ChatResponse) => ask(q, prior, [data], data);
  const item = await run(question);
  assert.equal(item.timeline?.offset, 6, item.text);
  const calc = await run(
    formatRedemptionQuestion("#1-8", {
      ...terms,
      startMonth: "2026-11",
      navDate: "2026-11-19",
    }),
    item
  );
  has(calc, "批次 1–6，共 7 批", "2026-11-01 #1-9", "下一页");
  const last = await run("下一页", calc);
  has(last, "批次 7–7，共 7 批", "2026-11-07 #1-15", "上一页");
  assert.equal(last.timeline?.offset, 6);
  has(await run("上一页", last), "批次 1–6，共 7 批");
  assert.equal((await run("返回时间线", last)).timeline?.offset, 6);
});

test("stock sale holding periods and fee questions stay separate from fund redemptions", async () => {
  const name = "青山制造";
  const symbol = "600123";
  const openDate = "2026-11-03";
  const closeDate = "2026-11-11";
  const buy = {
    ...fill(openDate, "买入", "100"),
    name,
    symbol,
    fee: "1",
    amount: "-1001",
    price: "10",
  };
  const sale = {
    ...buy,
    operation: "卖出",
    date: closeDate,
    amount: "1199",
    price: "12",
  };
  const data = month(nov.through, [
    {
      ...empty,
      transactions: [sale, buy],
      cleared: [
        {
          name,
          symbol,
          openDate,
          closeDate,
          profit: "198",
          fee: "2",
          buyPrice: "10",
          sellPrice: "12",
          cycleCount: 1,
        },
      ],
    },
  ]);
  const run = (q: string, prior?: ChatResponse) => ask(q, prior, [data], data);
  const selected = await run("L1", await run("11月1日到11月12日的交易流水"));
  const replay = await run("这笔持有期", selected);
  assert.equal(replay.timeline?.selected, "T2", replay.text);
  has(replay, "198.00");
  const wrong = await run("L1 赎回费", replay);
  assert.ok(!wrong.text.includes("198.00"), wrong.text);
  has(wrong, "基金赎回");
  const monthly = await run("#1-1", await run("交易时间线"));
  assert.ok(!(await run("持有几天", monthly)).text.includes("基金赎回"));
  has(await run(confirm, monthly), "基金赎回");
});

test("unknown currency needs an explicit assumption and one missing month cannot be inferred", async () => {
  const first = month(oct.through, [empty, { ...early, currency: null }]);
  const last = month(nov.through, [{ ...late, currency: null }, empty]);
  const initial = await ask(question, undefined, [first, last], last);
  const estimate = await ask(confirm, initial, [first, last], last);
  has(estimate, "相关月报的账户目录均未注明币种", "试算赎回费 6.00 元");
  has(await ask(confirm, initial, [oct, last], last), "部分月份缺少账户币种");
  const usd = month(nov.through, [{ ...late, currency: "USD" }, empty]);
  const unsupported = await ask(question, undefined, [oct, usd], usd);
  has(unsupported, "暂不支持试算");
  assert.ok(!unsupported.text.includes("可点「试算赎回费」"));
  const incomplete = month("2026-10-30", [empty, early]);
  has(
    await ask(confirm, await ask(question), [incomplete, nov]),
    "缺少完整月报"
  );
});

test("foreign statement currency blocks RMB estimates in the monthly, interval and paired timelines", async () => {
  const first = month(oct.through, [empty, { ...early, currency: null }]);
  const last = month(nov.through, [
    { ...late, currency: null, statementCurrency: "USD" },
    empty,
  ]);
  const run = (q: string, prior?: ChatResponse) =>
    ask(q, prior, [first, last], last);
  await Promise.all(
    ["交易时间线", range, compare].map(async (q) => {
      const ref = q === "交易时间线" ? current : "L1";
      const selected = await run(ref, await run(q));
      assert.equal(selected.timeline?.selected, ref, selected.text);
      assert.equal(selected.timeline.redemptionBlocked, true);
      const reply = await run(formatRedemptionQuestion(ref, terms), selected);
      const follow = await run(again, reply);
      for (const result of [selected, reply, follow]) {
        has(result, "人民币");
        assert.ok(!result.text.includes("预计到账"));
        assert.ok(result.review?.kind === "ths" && !result.review.redemption);
      }
    })
  );
});

test("receipt confirmation checks statement currency in the purchase month outside the selected timeline", async () => {
  const first = month(oct.through, [
    empty,
    { ...early, currency: null, statementCurrency: "HKD" },
  ]);
  const last = month(nov.through, [{ ...late, currency: null }, empty]);
  const run = (q: string, prior?: ChatResponse) =>
    ask(q, prior, [first, last], last);
  const selected = await run(question);
  const reply = await run(confirm, selected);
  has(reply, "2026-10", "人民币");
  assert.ok(!reply.text.includes("预计到账"));
  assert.ok(!JSON.stringify(reply.review).includes("1194"));
});

test("receipts must agree with the displayed account, day and original window row", async () => {
  const first = await ask("L1", await ask(compare));
  const r = first.review;
  assert.ok(r?.kind === "ths" && r.redemption && first.timeline);
  const parsed = formatRedemptionQuestion("L1", terms);
  const wrongEntry = {
    ...first,
    review: { ...r, redemption: { ...r.redemption, entry: 2 } },
  };
  has(await ask(parsed, wrongEntry), "重新查看交易时间线");
  const result = await ask(parsed, first);
  const t = result.timeline;
  assert.ok(t);
  for (const fields of [
    { operation: "申购" },
    { date: "2026-11-26" },
    { account: 2 },
    { book: "stock" },
  ]) {
    const timeline: unknown = {
      ...t,
      items: t.items.map((item) =>
        item.ref === "L1" ? { ...item, ...fields } : item
      ),
    };
    assert.equal(
      chatResponseSchema.safeParse({ ...result, timeline }).success,
      false
    );
  }
  assert.equal(
    chatResponseSchema.safeParse({ ...result, timeline: undefined }).success,
    false
  );
  const older = await ask("L2", result);
  has(older, "原月报 2026-10 · 流水 #2-1", "无法从流水金额倒推");
  assert.ok(!older.text.includes("预计到账"));
  const revised = await ask(
    formatRedemptionQuestion("L2", {
      ...terms,
      navDate: "2026-10-23",
      fee: undefined,
      net: undefined,
    }),
    older
  );
  has(revised, "试算赎回费 1.20 元", "持有 14 天", "剩余 800 份");
  assert.equal(saved(revised).account, 2);
  assert.deepEqual(saved(revised).history.versions, [oct.revision]);
});

const estimateText = /预计到账|试算赎回费 \d/u;
const listed = {
  name: "海岸指数ETF",
  symbol: "510888",
  type: "ETF",
  market: "SH",
};
const feeder = {
  name: "海岸指数ETF联接基金",
  symbol: "008765",
  type: "fund",
  market: "OTC",
};

async function quoteFund(q: string, ref: string, security: typeof listed) {
  const { symbol, name } = security;
  const account = fund(
    [
      { ...fill("2026-11-27", "赎回", "1000"), symbol, name },
      { ...fill("2026-11-24", "申购", "1000"), symbol, name },
    ],
    security
  );
  const data = month(nov.through, [account]);
  const run = (text: string, prior?: ChatResponse) =>
    ask(text, prior, [data], data);
  const item = await run(ref, await run(q));
  assert.equal(item.timeline?.selected, ref, item.text);
  has(item, name, symbol);
  if (security === listed) {
    assert.equal(item.timeline.redemptionBlocked, true);
    assert.ok(!item.text.includes("可点「试算赎回费」"));
    has(item, "场外基金");
  }
  const request = formatRedemptionQuestion(ref, {
    ...terms,
    startMonth: data.month,
    fee: undefined,
    net: undefined,
  });
  return run(request, item);
}

for (const [q, ref] of [
  ["交易时间线", current],
  ["11月24日到11月27日的交易流水", "L1"],
] as const) {
  test(`${ref} refuses an OTC quote for an exchange-listed ETF`, async () => {
    const answer = await quoteFund(q, ref, listed);
    assert.doesNotMatch(answer.text, estimateText);
    has(answer, "市场或品种");
    const { review } = answer;
    if (review?.kind === "ths") {
      assert.ok(!(review.redemption && "terms" in review.redemption));
    }
  });

  test(`${ref} accepts an OTC feeder fund with ETF in its name`, async () => {
    const answer = await quoteFund(q, ref, feeder);
    has(answer, "试算赎回费 18.00 元", "预计到账 1182.00 元", "持有 3 天");
    assert.equal(saved(answer).ref, ref);
  });
}
