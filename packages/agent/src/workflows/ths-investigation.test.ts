import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type ChatResponse,
  chatRequestSchema,
  chatResponseSchema,
  conversationTurnSchema,
  type InvestigationScope,
  investigationActions,
  type StoredThsMonth,
  type ThsHistoryAccount,
  thsMonthSchema,
} from "@milo/contracts";
import {
  createInvestigationPlanner,
  type InvestigationPlanner,
} from "../agents/investigation-planner.js";
import { localReview } from "./local-review.js";

const sensitive = /私有|隐藏账户|private:/u;
const invalidPeriod = /区间|指定|日期/u;
const first = "2026-12-01";
const second = "2026-12-02";
const today = "2026-12-28";
const owner = randomUUID();
const fail = () => assert.fail("no other source, model or writes");
function book(id = "one", day = first): ThsHistoryAccount {
  const symbol = "600123";
  const name = "测试证券";
  const end = day === first ? second : day;
  const items = [
    { symbol, name, market: "SH", type: "股票", profit: "-100" },
    {
      symbol: "000001",
      name: "其他证券",
      market: "SZ",
      type: "股票",
      profit: "20",
    },
  ];
  const row = {
    symbol,
    name,
    quantity: "10",
    price: "10",
    amount: "100",
    cost: null,
    fee: "1",
    note: "私有备注",
    date: end,
  };
  return {
    name: "隐藏账户",
    externalId: `private:${id}`,
    kind: "stock",
    currency: "CNY",
    profit: "-80",
    sourceAsOf: null,
    daily: [
      {
        date: end,
        profit: "-80",
        asset: "920",
        netAsset: "920",
        netValue: "0.92",
      },
    ],
    openingNav: {
      date: day === first ? "2026-11-30" : "2026-10-31",
      netValue: "1",
    },
    attribution: {
      days: [{ date: end, profit: "-80", items }],
      items,
      total: "-80",
    },
    cash: {
      startAsset: "1000",
      endAsset: "920",
      moneyIn: "0",
      moneyOut: "0",
      bonus: "0",
      profit: "-80",
    },
    cleared: [],
    transactions: [
      { ...row, operation: "买入" },
      { ...row, operation: "卖出" },
    ],
  };
}
function save(accounts = [book()], through = today): StoredThsMonth {
  return {
    ...thsMonthSchema.parse({ month: through.slice(0, 7), through, accounts }),
    revision: randomUUID(),
    importedAt: `${through}T00:00:00.000Z`,
  };
}
const data = save();
const earlier = save(
  [book("two", "2026-11-30"), book("one", "2026-11-30")],
  "2026-11-30"
);
const options = {
  investigate: undefined as InvestigationPlanner | undefined,
  riskPreference: undefined as string | undefined,
  current: data,
  months: [earlier, data],
  revision: owner,
  criteria: "每日交易不超过1笔\n同一证券同日不双向交易\n私有原则",
  signal: new AbortController().signal,
};
async function ask(
  question: string,
  review?: ChatResponse["review"],
  settings: Partial<typeof options> = {}
) {
  const { current, months, revision, criteria, riskPreference, signal } = {
    ...options,
    ...settings,
  };
  const request = chatRequestSchema.parse({
    local: true,
    historyMonth: current.month,
    review,
    messages: [{ role: "user", content: question }],
  });
  return chatResponseSchema.parse(
    await localReview(
      request,
      {
        history: () => Promise.resolve(current),
        historyRange: (a, b) =>
          Promise.resolve(months.filter((m) => m.month >= a && m.month <= b)),
        profile: () =>
          Promise.resolve({
            revision,
            profile:
              criteria || riskPreference
                ? {
                    criteria,
                    horizon: "私有期限",
                    goal: "私有目标",
                    riskPreference,
                  }
                : null,
          }),
        investigate: settings.investigate,
        plan: fail,
        journal: fail,
        snapshots: fail,
        positionSnapshots: fail,
      },
      signal,
      today
    )
  );
}
async function report(
  question = "综合复盘",
  review?: InvestigationScope,
  settings: Partial<typeof options> = {}
) {
  const output = await ask(question, review, settings);
  assert.ok(output.review?.kind === "investigation", output.text);
  assert.doesNotMatch(JSON.stringify(output), sensitive);
  return { scope: output.review, text: output.text };
}
test("a loss investigation links only reconciled leaders to trades and flags rows once across rules", async () => {
  const { scope, text } = await report(
    "帮我全面分析最近亏损的原因，并找出我的决策问题"
  );
  assert.equal(scope.objective, "loss");
  assert.ok(text.includes("最大拖累 -100.00"));
  assert.ok(text.includes("其中 2 条出现在原则偏差分组"));
  assert.ok(text.includes("净转入 0.00"));
  assert.ok(text.includes("最大回撤 8.00%"));
  assert.deepEqual(scope.page[0]?.steps, [
    "trades",
    "cash",
    "attribution",
    "focus",
    "curve",
    "stress",
  ]);
  assert.deepEqual(scope.activity, ["behavior", "rules"]);
  const gain = await report("为什么赚了钱");
  assert.ok(gain.text.includes("小计没有盈利"));
  assert.ok(gain.text.includes("最大正贡献 +20.00"));
  assert.ok(!gain.scope.page[0]?.evidence.includes("focus"));
  const risk = await report("帮我深入分析回撤原因");
  assert.deepEqual(risk.scope.page[0]?.steps.slice(0, 3), [
    "trades",
    "curve",
    "stress",
  ]);
});
test("all suggested evidence opens the original period and its native follow-ups", async () => {
  const { scope } = await report();
  const actions = investigationActions(scope);
  assert.equal(actions.length, 8);
  await Promise.all(
    actions.map(async (choice) => {
      const reply = await ask(choice.question, scope);
      const message = choice.question + reply.text;
      if (choice.source === "rules" || choice.source === "behavior") {
        assert.equal(
          reply.habits?.view,
          choice.source === "rules" ? "deviations" : "days",
          message
        );
        const group = await ask("G1", reply.review);
        assert.ok(group.habits?.evidence);
      } else {
        assert.ok(reply.review?.kind === "ths", message);
        const range = reply.review.period ?? reply.review.curve;
        assert.equal(range?.start, first, message);
        assert.equal(range.end, today);
        assert.equal(reply.review.account, 1);
        if (choice.source === "trades" || choice.source === "focus") {
          assert.equal(reply.timeline?.kind, "window", message);
          const selected = await ask("L1 的费用和备注", reply.review);
          assert.ok(selected.text.includes("私有备注"));
        } else if (choice.source === "cash") {
          assert.equal(reply.review.view, "cash", message);
        } else if (choice.source === "attribution") {
          assert.ok(reply.charts?.length, message);
        } else if (choice.source === "curve") {
          assert.ok(reply.curves?.length, message);
        } else {
          assert.ok(reply.drawdownDays, message);
        }
      }
    })
  );
});
test("incomplete, ambiguous and tied results do not manufacture a security decision", async () => {
  const bad = book();
  bad.profit = "-81";
  bad.openingNav = undefined;
  const mismatch = await report("综合复盘", undefined, {
    current: save([bad]),
  });
  assert.ok(mismatch.text.includes("未核对一致"));
  assert.deepEqual(mismatch.scope.page[0]?.steps, [
    "trades",
    "cash",
    "attribution",
    "curve",
  ]);
  const tied = book();
  if (!tied.attribution) {
    assert.fail();
  }
  const [original] = tied.attribution.items;
  assert.ok(original);
  tied.attribution.items.splice(
    0,
    1,
    { ...original, profit: "-50" },
    { ...original, profit: "-50", symbol: "600124" }
  );
  const { scope, text } = await report("综合复盘", undefined, {
    current: save([tied]),
    criteria: "",
  });
  assert.ok(text.includes("2 个品种并列"));
  assert.ok(!scope.page[0]?.steps.includes("focus"));
  assert.deepEqual(scope.activity, ["behavior"]);
  const detail = await ask("主要品种流水", scope);
  assert.ok(detail.text.includes("当前页"));
});
test("previous month, changed order and individual selection keep the right ledger identity", async () => {
  const current = save([book("one"), book("two")]);
  const earlierOnly = await report(
    "帮我复盘一下上个月的所有交易，看看哪些操作有问题",
    undefined,
    { current }
  );
  assert.equal(earlierOnly.scope.period.start, "2026-11-01");
  assert.equal(earlierOnly.scope.period.end, "2026-11-30");
  const selected = await report("只看账户1", earlierOnly.scope, { current });
  assert.equal(selected.scope.account, 1);
  assert.ok(selected.text.includes("未核对按全部账户"));
  const line = await ask("主要品种流水", selected.scope, { current });
  assert.equal(line.timeline?.items[0]?.account, 2);
  assert.equal(line.timeline?.items[0]?.date, "2026-11-30");
  const result = await ask("账户1的收益归因", earlierOnly.scope, { current });
  assert.ok(
    result.review?.kind === "ths" &&
      result.review.period?.start === "2026-11-01",
    result.text
  );
  const updated = await ask("账户1的收益归因", earlierOnly.scope, {
    current,
    months: [{ ...earlier, revision: randomUUID() }],
  });
  assert.ok(updated.text.includes("已更新"));
  const bad = await ask("账户1的收益归因", earlierOnly.scope, {
    current,
    revision: randomUUID(),
  });
  assert.ok(bad.text.includes("已更新"));
});
test("pages require a visible, recalculated action; the month and profile pin every follow-up", async () => {
  const current = save(["a", "b", "c", "d"].map((id) => book(id)));
  const { scope } = await report("综合复盘", undefined, { current });
  const page = await report("下一页", scope, { current });
  assert.equal(page.scope.page[0]?.account, 4);
  assert.equal(
    (await report("上一页", page.scope, { current })).scope.offset,
    0
  );
  assert.ok(
    (await ask("账户1的交易时间线", page.scope, { current })).text.includes(
      "当前页"
    )
  );
  assert.ok(
    (await ask("收益归因", scope, { current })).text.includes("请指定")
  );
  assert.ok(
    (await ask("下一页", scope, { current: data })).text.includes("已更新")
  );
  assert.ok((await ask("复盘依据 · 账户1的收益归因")).text.includes("当前页"));
  assert.ok((await ask("最近三个月的综合复盘")).text.includes("缺少完整月报"));
  assert.ok(
    (await ask("帮我综合分析未知股票的亏损原因")).text.includes("完整账户")
  );
  assert.ok((await ask("帮我分析账户9亏损的原因")).text.includes("有效账户"));
  assert.match((await ask("同时比较9月和10月的综合复盘")).text, invalidPeriod);
  await assert.rejects(
    ask("综合复盘", undefined, { signal: AbortSignal.abort() }),
    { name: "AbortError" }
  );
});
test("investigation scopes cannot cross into a provider, another month, or an unanswered turn", async () => {
  const { scope: review, text: answer } = await report();
  const messages = [{ role: "user", content: "复盘依据 · 账户1的交易时间线" }];
  for (const flags of [
    {},
    { local: true },
    { local: true, historyMonth: "2026-11" },
    { holdingsOnly: true },
  ]) {
    assert.equal(
      chatRequestSchema.safeParse({ review, messages, ...flags }).success,
      false
    );
  }
  const row = {
    id: randomUUID(),
    local: true,
    historyMonth: data.month,
    review,
    question: "综合复盘",
    answer,
  };
  assert.ok(conversationTurnSchema.safeParse(row).success);
  assert.ok(
    !conversationTurnSchema.safeParse({ ...row, answer: null }).success
  );
  const bad = { account: 1, steps: ["trades"], evidence: ["focus"] };
  assert.ok(
    !chatResponseSchema.safeParse({
      text: answer,
      review: { ...review, page: [bad] },
    }).success
  );
});

test("the next available checks depend on observed results and the model cannot suppress verification", async () => {
  const calls: Parameters<InvestigationPlanner>[0][] = [];
  const investigate: InvestigationPlanner = (state) => {
    calls.push(state);
    const choice = state.findings.includes("unique_driver")
      ? "focus"
      : "attribution";
    return Promise.resolve(choice);
  };
  const { scope, text } = await report("分析我上个月亏损的原因", undefined, {
    investigate,
    current: save([book("one"), book("two")]),
  });
  assert.equal(calls.length, 3);
  assert.ok(!calls[0]?.available.includes("focus"));
  assert.ok(calls[1]?.findings.includes("unique_driver"));
  assert.ok(calls[1]?.available.includes("focus"));
  assert.ok(calls[2]?.findings.includes("driver_traded"));
  assert.deepEqual(scope.guided, ["attribution", "focus"]);
  assert.ok(scope.page[0]?.steps.includes("cash"));
  assert.ok(text.includes("最大拖累"));
  const sent = JSON.stringify(calls);
  assert.doesNotMatch(sent, sensitive);
  assert.ok(
    !(
      sent.includes("600123") ||
      sent.includes("2026") ||
      sent.includes("亏损") ||
      sent.includes("100")
    )
  );
});

test("local planner unavailability, duplicate tools and replay preserve deterministic results", async () => {
  const original = await report();
  const failed = await report("综合复盘", undefined, {
    investigate: () => Promise.reject(new Error("model unavailable")),
  });
  assert.deepEqual(failed, original);
  const ignored = await report("综合复盘", undefined, {
    investigate: () => Promise.resolve("stress"),
  });
  assert.deepEqual(ignored, original);
  const guided = await report("综合复盘", undefined, {
    investigate: (s) =>
      Promise.resolve(s.completed.length ? "stress" : "curve"),
  });
  assert.deepEqual(guided.scope.guided, ["curve", "stress"]);
  let calls = 0;
  const replay = await report("返回综合复盘", guided.scope, {
    investigate: () => {
      calls += 1;
      return Promise.resolve("cash");
    },
  });
  assert.deepEqual(replay, guided);
  assert.equal(calls, 0);
  const controller = new AbortController();
  await assert.rejects(
    ask("综合复盘", undefined, {
      signal: controller.signal,
      investigate: () => {
        controller.abort();
        return Promise.resolve("curve");
      },
    }),
    { name: "AbortError" }
  );
});
test("a cloud-enabled Ollama daemon receives no private investigation request", async () => {
  const targets: string[] = [];
  const investigate = createInvestigationPlanner("example", (url) => {
    targets.push(String(url));
    return Promise.resolve(Response.json({ cloud: { disabled: false } }));
  });
  const answer = await report("综合复盘", undefined, { investigate });
  assert.equal(answer.scope.guided, undefined);
  assert.deepEqual(targets, ["http://127.0.0.1:11434/api/status"]);
});
const installed = process.env.MILO_TEST_OLLAMA_MODEL;
test("a real offline model selects checks again after receiving categorical evidence", {
  skip: installed
    ? false
    : "Set MILO_TEST_OLLAMA_MODEL to a local tool-capable model.",
}, async () => {
  const investigate = createInvestigationPlanner(installed ?? "");
  const { scope } = await report("我上个月亏损的原因是什么", undefined, {
    investigate,
    current: save([book("one"), book("two")]),
  });
  assert.ok(
    scope.guided && scope.guided.length >= 2,
    JSON.stringify(scope.guided)
  );
});

test("check a saved per-account cap without copying private text or assuming general risk language is numeric", async () => {
  const check = async (riskPreference: string, current = data) => {
    const result = await report("综合复盘", undefined, {
      riskPreference,
      current,
      months: [current],
      criteria: "",
    });
    assert.ok(!JSON.stringify(result).includes(riskPreference));
    return result.text;
  };
  const above = await check("每个账户最大回撤不超过7.99%");
  assert.ok(above.includes("超过了单账户上限"));
  assert.ok(!above.includes("7.99"));
  assert.ok(
    (await check("单账户最大回撤不超过8%")).includes("未显示单账户回撤超限")
  );
  assert.ok(!(await check("组合最大回撤不超过7%")).includes("风险偏好"));
  const missing = book();
  const [day] = missing.daily;
  assert.ok(day);
  day.netValue = null;
  assert.ok(
    (await check("各账户最大回撤最多8%", save([missing]))).includes(
      "不足以核对"
    )
  );
});
