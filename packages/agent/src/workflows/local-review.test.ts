import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  chatResponseSchema,
  parseHoldingsCsv,
  parseTradeCsv,
  type ReviewScope,
  type TradeJournal,
} from "@milo/contracts";
import { createLocalPlanner } from "../agents/local-planner.js";
import { localReview } from "./local-review.js";
import { reviewPeriod } from "./review-period.js";

const sample = (name: string) =>
  readFileSync(
    new URL(`../../../../apps/web/public/${name}-example.csv`, import.meta.url),
    "utf8"
  );
const journal: TradeJournal = {
  importedAt: "2026-10-14T11:00:00.000Z",
  revision: randomUUID(),
  entries: parseTradeCsv(sample("trades")),
};
const { signal } = new AbortController();
async function ask(content: string, review?: ReviewScope, data = journal) {
  const answer = await localReview(
    { local: true, messages: [{ role: "user", content }], review },
    {
      journal: () => Promise.resolve(data),
      snapshots: () => Promise.reject(new Error("unexpected portfolio read")),
      plan: () => Promise.reject(new Error("unexpected model call")),
    },
    signal,
    "2026-11-30"
  );
  return chatResponseSchema.parse(answer);
}

test("CSV trading habits keep the journal behavior report and inherited filters", async () => {
  const questions = [
    "交易习惯",
    "我的操作习惯",
    "买卖习惯",
    "我是不是频繁交易",
  ];
  const answers = await Promise.all(questions.map((q) => ask(q)));
  for (const answer of answers) {
    assert.ok(answer.review?.kind === "journal", answer.text);
    assert.equal(answer.review.view, "behavior");
    assert.equal(answer.habits, undefined);
    assert.ok(answer.text.includes("买入 3 笔，卖出 2 笔"));
    assert.ok(answer.text.includes("交易时的备注"));
  }
  const selected = await ask("复盘 #T06");
  const filtered = await ask("这只的交易习惯呢", selected.review);
  assert.ok(filtered.review?.kind === "journal");
  assert.equal(filtered.review.symbol, "DEMO-A");
  assert.equal(filtered.review.view, "behavior");
  assert.ok(filtered.text.includes("买入 2 笔，卖出 1 笔"));
  assert.ok(!filtered.text.includes("DEMO-B"));
});

test("month-only habit questions cannot use the CSV journal, holdings or planner", async () => {
  const never = () => assert.fail("unexpected data or planner access");
  const tools = {
    journal: never,
    snapshots: never,
    profile: never,
    plan: never,
  };
  await Promise.all(
    [
      "原则偏差",
      "我的操作符合投资原则吗",
      "反复交易",
      "同日双向",
      "交易频率",
      "Ｇ１",
      "E1 费用",
      "交易习惯中哪些违反了我的投资原则",
      "交易习惯中的原 则 偏 差",
      "操作习惯 Ｅ ２",
      "返回操作习惯",
    ].map(async (content) => {
      const answer = await localReview(
        { local: true, messages: [{ role: "user", content }] },
        tools,
        signal
      );
      assert.ok(answer.text.includes("选择已同步的月份"), content);
      assert.equal(answer.review, undefined);
    })
  );
});

test("scope follows the exact sale, its moving cost and a subsequent mark", async () => {
  const result = await ask("复盘交易 #T06");
  assert.ok(result.text.includes("+396"));
  const follow = await ask("这笔的成本怎么算", result.review);
  assert.ok(
    follow.text.includes("2204 ÷ 200 = 11.02") &&
      follow.text.includes("#T02") &&
      follow.text.includes("#T04")
  );
  const alternative = await ask("如果没卖呢", follow.review);
  assert.ok(
    alternative.text.includes("-198") && alternative.text.includes("#T08")
  );
  const note = await ask("备注是什么", alternative.review);
  assert.ok(note.text.includes("减半") && !note.text.includes("+396"));
  const own = await ask("这只的收益贡献", note.review);
  assert.ok(own.text.includes("+613") && !own.text.includes("DEMO-B"));
  const all = await ask("复盘全部流水", own.review);
  assert.ok(all.text.includes("+409") && all.text.includes("+9500"));
  assert.deepEqual(
    all.charts?.[0]?.items.map((i) => i.amount),
    ["613", "-204"]
  );
});

test("multiple matches and changed journals never silently select a different trade", async () => {
  const ambiguous = await ask("复盘这笔交易");
  assert.ok(ambiguous.text.includes("请用流水号"));
  const sale = await ask("最近一笔卖出", ambiguous.review);
  assert.ok(sale.text.includes("#T07"));
  const changed = await ask("这笔的成本怎么算", sale.review, {
    ...journal,
    revision: randomUUID(),
  });
  assert.ok(changed.text.includes("重新复盘") && !changed.review);
  assert.ok((await ask("复盘 #T07 和 #T06")).text.includes("每次"));
  const unknown = await ask("只看不存在的股票呢", sale.review);
  assert.ok(unknown.text.includes("未找到唯一"));
});

test("incomplete valuation produces a partial series, dates and account filters are visible", async () => {
  const part = await ask("2026-10-12 到 2026-10-14 的收益贡献");
  assert.ok(
    part.text.includes("2026-10-11") && part.text.includes("无法核算期间总盈亏")
  );
  assert.equal(part.charts?.[0]?.title, "已实现与净分红");
  const filtered = await ask("只看示例甲呢", part.review);
  assert.ok(
    filtered.text.includes("2026-10-12") && !filtered.text.includes("DEMO-B")
  );
  const missing = await ask("今年12月呢", filtered.review);
  assert.ok(missing.text.includes("范围外"));
});

test("relative dates span years and invalid periods ask for clarification", () => {
  const today = "2026-01-02";
  assert.deepEqual(reviewPeriod("上个月", today), {
    start: "2025-12-01",
    end: "2025-12-31",
  });
  assert.deepEqual(reviewPeriod("上周", today), {
    start: "2025-12-22",
    end: "2025-12-28",
  });
  assert.deepEqual(reviewPeriod("去年10月", today), {
    start: "2025-10-01",
    end: "2025-10-31",
  });
  assert.deepEqual(reviewPeriod("去年第一季度", today), {
    start: "2025-01-01",
    end: "2025-03-31",
  });
  assert.deepEqual(reviewPeriod("2024年2月", today), {
    start: "2024-02-01",
    end: "2024-02-29",
  });
  for (const q of [
    "2026-02-29",
    "2026年13月",
    "2026-01-02到2026-01-01",
    "最近几个月",
  ]) {
    assert.equal(typeof reviewPeriod(q, today), "string");
  }
});

test("position questions only load snapshots and an old scenario cannot select a changed investment", async () => {
  let importedAt = "2026-06-30T12:00:00.000Z";
  const tools = {
    journal: () => Promise.reject(new Error("unexpected journal read")),
    snapshots: () =>
      Promise.resolve([
        {
          accounts: parseHoldingsCsv(sample("holdings")),
          importedAt,
          source: "csv" as const,
        },
      ]),
  };
  const review = (content: string, scope?: ReviewScope) =>
    localReview(
      { local: true, messages: [{ role: "user", content }], review: scope },
      tools,
      signal
    );
  const overview = await review("组合体检");
  assert.equal(overview.charts?.[0]?.title, "持仓占比");
  const stock = await review("我的中芯国际持仓是多少");
  assert.ok(stock.text.includes("9800"));
  const scenario = await review("假设把它降到10%", stock.review);
  assert.ok(scenario.text.includes("3510") && scenario.text.includes("假设"));
  importedAt = "2026-07-01T12:00:00.000Z";
  assert.ok(
    (await review("再降到5%", scenario.review)).text.includes("持仓已经更新")
  );
});

test("optional Ollama planner accepts a tool choice, never model prose as investment data", async () => {
  const requests: string[] = [];
  const planner = createLocalPlanner("local-fixture", (url, init) => {
    requests.push(String(url));
    assert.equal(init?.redirect, "error");
    if (String(url).endsWith("/api/status")) {
      return Promise.resolve(Response.json({ cloud: { disabled: true } }));
    }
    return Promise.resolve(
      Response.json({
        id: "fixture",
        object: "chat.completion",
        created: 1,
        model: "local-fixture",
        choices: [
          {
            index: 0,
            finish_reason: "tool_calls",
            message: {
              role: "assistant",
              content: "invented text",
              tool_calls: [
                {
                  id: "fixture-call",
                  type: "function",
                  function: {
                    name: "choose_review",
                    arguments: JSON.stringify({ intent: "risk" }),
                  },
                },
              ],
            },
          },
        ],
      })
    );
  });
  assert.equal(await planner("我的鸡蛋放一个篮子了吗", signal), "risk");
  assert.deepEqual(requests, [
    "http://127.0.0.1:11434/api/status",
    "http://127.0.0.1:11434/v1/chat/completions",
  ]);
});

test("journal follow-ups step through the same position and never infer timed changes from latest snapshots", async () => {
  const sale = await ask("复盘 #T06");
  const before = await ask("上一笔买入呢", sale.review);
  assert.ok(before.text.includes("#T04") && before.text.includes("第二次买入"));
  const summary = await ask("上个月仓位怎么变了");
  assert.ok(
    summary.text.includes("2026-10-01") && summary.text.includes("2026-10-31")
  );
  const best = await ask("哪笔交易赚得最多");
  assert.ok(best.text.includes("单笔盈利最多") && best.text.includes("#T06"));
});

test("security rankings and portfolio performance are distinct from single-sale rankings", async () => {
  const sale = await ask("复盘 #T07");
  const result = await ask("哪只股票赚得最多？", sale.review);
  assert.ok(result.text.includes("+613") && result.text.includes("DEMO-B"));
  const period = await ask(
    "2026 年 10 月 8 日到 2026 年 10 月 14 日组合表现如何？"
  );
  assert.ok(period.text.includes("期间总盈亏") && period.text.includes("+409"));
  assert.ok((await ask("哪笔交易亏得最多？")).text.includes("单笔亏损最多"));
});

test("a missing THS month never triggers CSV analysis, portfolio reads or model planning", async () => {
  const result = await localReview(
    {
      local: true,
      historyMonth: "2026-11",
      messages: [{ role: "user", content: "我的交易流水" }],
    },
    {
      history: (month) => {
        assert.equal(month, "2026-11");
        return Promise.resolve(null);
      },
      snapshots: () => assert.fail("holdings"),
      journal: () => assert.fail("CSV"),
      plan: () => assert.fail("planner"),
    },
    signal
  );
  assert.ok(result.text.includes("同步该月"));
});
