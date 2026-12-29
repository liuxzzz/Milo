import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type ChatResponse,
  chatRequestSchema,
  chatResponseSchema,
  type StoredThsMonth,
  type ThsHistoryAccount,
  thsMonthSchema,
} from "@milo/contracts";
import { localReview } from "./local-review.js";
import { habitQuery } from "./ths-habit-query.js";

const sensitive = /secret-horizon|只研究|模拟账本|private:/u;
const unsupported = /违规|冲动|先买后卖/u;
const never = () => assert.fail("wrong ledger or model");
const today = "2026-12-28";
const since = "2026-11-30";
const revision = randomUUID();
const criteria = [
  "每日交易不超过3笔",
  "同一证券同日不双向交易",
  "每月交易不超过9笔",
  "只研究关注的行业",
];
function trade(date: string, operation = "买入", symbol = "600123") {
  return {
    date,
    operation,
    symbol,
    name: "测试证券",
    amount: "520",
    quantity: "10",
    fee: "2.55",
    price: "52",
    cost: null,
    note: "模拟拆单核对",
  };
}
function book(
  label: string,
  transactions: ThsHistoryAccount["transactions"]
): ThsHistoryAccount {
  return {
    name: "模拟账本",
    externalId: `private:${label}`,
    kind: "stock",
    currency: "CNY",
    profit: null,
    cash: null,
    sourceAsOf: null,
    daily: [],
    cleared: [],
    transactions,
  };
}
function save(through: string, accounts: ThsHistoryAccount[]): StoredThsMonth {
  return {
    ...thsMonthSchema.parse({ through, accounts, month: through.slice(0, 7) }),
    revision: randomUUID(),
    importedAt: `${through}T12:00:00.000Z`,
  };
}
const day = "2026-12-01";
const earlier = save(since, [
  book("unit2", []),
  book("unit1", [trade(since, "卖出")]),
]);
const recent = save(today, [
  book("unit1", [
    trade(day, "分红"),
    trade(day, "卖出"),
    ...Array.from({ length: 6 }, () => trade(day)),
    ...Array.from({ length: 7 }, (_, i) => trade(`2026-12-0${i + 2}`)),
  ]),
  book("unit2", [trade(day, "买入")]),
]);
async function ask(
  question: string,
  previous?: ChatResponse,
  rules = criteria
) {
  const request = chatRequestSchema.parse({
    local: true,
    historyMonth: recent.month,
    review: previous?.review,
    messages: [{ role: "user", content: question }],
  });
  const result = chatResponseSchema.parse(
    await localReview(
      request,
      {
        history: () => Promise.resolve(recent),
        historyRange: (first, last) =>
          Promise.resolve(
            [earlier, recent].filter((m) => m.month >= first && m.month <= last)
          ),
        profile: () =>
          Promise.resolve({
            revision,
            profile: rules.length
              ? { criteria: rules.join("\n"), horizon: "secret-horizon" }
              : null,
          }),
        snapshots: never,
        journal: never,
        plan: never,
        positionSnapshots: never,
      },
      new AbortController().signal,
      today
    )
  );
  assert.doesNotMatch(JSON.stringify(result), sensitive);
  return result;
}
function data(result: ChatResponse) {
  assert.ok(result.habits, result.text);
  return result.habits;
}
test("daily recap questions show one date and preserve both bounds for drill-down", async () => {
  const reports = await Promise.all(
    ["交易频率", "原则偏差"].map((topic) => ask(`全部账户，${day}的${topic}`))
  );
  for (const report of reports) {
    assert.ok(report.text.startsWith(`**${day} · 全部账户 · 共 8 笔**`));
    assert.equal(data(report).start, day);
    assert.equal(data(report).end, day);
  }
});
test("monthly frequency counts confirmed rows, not cash events or presumed trading intent", async () => {
  const report = await ask("我最近是不是频繁交易？");
  const rows = data(report);
  assert.equal(rows.total, 15);
  assert.equal(rows.excluded, 1);
  assert.equal(rows.activeDays, 8);
  assert.equal(rows.buys, 14);
  assert.equal(rows.sells, 1);
  assert.equal(rows.repeatCount, 1);
  assert.equal(rows.bothCount, 1);
  assert.equal(rows.deviationCount, 3);
  assert.equal(rows.groups[0]?.title, day);
  assert.deepEqual(rows.groups[0]?.breaches, [1]);
  assert.ok(report.text.includes("单日最多 8 笔"));
  assert.ok(report.text.includes("其中 1 天有多笔交易"));
  assert.doesNotMatch(report.text, unsupported);
  const end = await ask("下一页", report);
  assert.deepEqual(
    data(end).groups.map((g) => g.number),
    [7, 8]
  );
  assert.equal(data(await ask("上一页", end)).offset, 0);
  const grouped = await ask("G7", end);
  assert.equal(data(grouped).evidence?.count, 1);
  assert.deepEqual(data(await ask("返回操作习惯", grouped)), data(end));
});
test("multi-month habits, period and account follow-ups retain original ordering and source ordinals", async () => {
  const initial = await ask("最近两个月我有哪些重复出现的操作习惯？");
  const report = data(initial);
  assert.equal(report.start, "2026-11-01");
  assert.equal(report.view, "repeated");
  assert.equal(report.total, 16);
  assert.equal(report.groups[0]?.days, 9);
  assert.ok(initial.text.includes("最多的一组涉及 9 天"));
  assert.ok(!initial.text.includes("单日最多"));
  const group = await ask("G1 的流水", initial);
  assert.equal(data(group).evidence?.count, 15);
  const last = await ask("下一页", await ask("下一页", group));
  const entry = data(last).evidence?.rows.at(-1);
  assert.equal(entry?.date, since);
  assert.equal(entry?.account, 1);
  assert.equal(entry?.sourceAccount, 2);
  assert.equal(entry?.entry, 1);
  const result = await ask("E15 的费用和备注", last);
  assert.ok(result.text.includes("2026-11 月报 #2-1"));
  assert.ok(result.text.includes("费用 2.55"));
  assert.ok(result.text.includes("模拟拆单核对"));
  assert.equal(data(result).evidence?.selected, 15);
  assert.equal(data(await ask("手续费呢", result)).evidence?.selected, 15);
  const scoped = await ask("只看账户2", result);
  assert.equal(data(scoped).total, 1);
  assert.equal(data(scoped).start, report.start);
  assert.equal(data(scoped).view, "repeated");
  const november = await ask("上个月呢", scoped);
  assert.equal(data(november).account, 2);
  assert.equal(data(november).total, 0);
  const reset = await ask("操作习惯", november);
  assert.equal(data(reset).account, undefined);
  assert.equal(data(reset).start, day);
});
test("principle comparisons keep overlapping groups and never imply that today's rule was in force", async () => {
  const initial = await ask("哪些操作偏离了我的投资原则");
  const summary = data(initial);
  assert.equal(summary.view, "deviations");
  assert.deepEqual(summary.groups.flatMap((g) => g.breaches).sort(), [1, 2, 3]);
  assert.ok(initial.text.includes("当前原则"));
  assert.ok(
    summary.groups.some((g) =>
      g.title.includes("当日共 8 笔，超出 M1 上限 5 笔")
    )
  );
  assert.ok(
    summary.groups.some((g) =>
      g.title.includes("所选日期内共 15 笔，超出 M3 上限 6 笔")
    )
  );
  assert.ok(!initial.text.includes("单日最多"));
  const both = await ask("同日双向", initial);
  assert.equal(data(both).groups[0]?.sells, 1);
  assert.equal(data(both).groups[0]?.buys, 6);
  assert.deepEqual(data(both).groups[0]?.breaches, [2]);
  assert.ok(both.text.includes("1 组，涉及 1 天"));
  assert.ok(!both.text.includes("单日最多"));
  assert.ok(!both.text.includes("最多 9 笔"));
  const two = await ask("反复交易", both);
  assert.equal(data(two).view, "repeated");
  const check = await ask("账户1的操作符合投资原则吗", two);
  assert.equal(data(check).deviationCount, 1);
  assert.ok(check.text.includes("未核对按全部账户"));
  const all = await ask("全部账户", check);
  assert.deepEqual(data(all), summary);
  const empty = await ask("原则偏差", undefined, []);
  assert.equal(data(empty).count, 0);
  assert.ok(empty.text.includes("个人记忆"));
});
test("a typed trading cap cannot be replaced with a different saved principle", async () => {
  const prior = await ask("操作习惯");
  const check = await ask("我遵守了每日交易不超过7笔的原则吗？", prior);
  assert.equal(check.habits, undefined);
  assert.ok(check.text.includes("个人记忆"));
  assert.ok(check.text.includes("原则偏差"));
  const rules = ["每日交易不超过7笔", "每日交易不超过5笔", "每日交易不超过8笔"];
  const report = data(await ask("原则偏差", undefined, rules));
  assert.deepEqual(report.groups[0]?.breaches, [1, 2]);
  assert.ok(
    report.groups[0]?.title.includes("超出 M1 上限 1 笔，超出 M2 上限 3 笔")
  );
});
test("a named time interval is explicit and honors daily caps without inferring monthly compliance", async () => {
  const initial = await ask("11月30日到12月1日的交易频率");
  assert.equal(data(initial).total, 9);
  assert.equal(data(initial).deviationCount, 2);
  assert.ok(initial.text.includes("部分月份"));
  const follow = await ask("我哪一天交易最多", initial);
  assert.equal(data(follow).groups[0]?.title, day);
  assert.equal(data(follow).total, 9);
  const deviation = await ask("原则偏差", follow);
  assert.equal(data(deviation).groups.length, 2);
});

test("all three digest shortcuts open the requested cross-month window without a prior scope", async () => {
  for (const result of await Promise.all(
    ["交易频率", "原则偏差", "收益归因"].map((topic) =>
      ask(`全部账户，2026-11-30到2026-12-06的${topic}`)
    )
  )) {
    const { review } = result;
    assert.ok(review?.kind === "habits" || review?.kind === "ths", result.text);
    assert.equal(review.period?.start, "2026-11-30", result.text);
    assert.equal(review.period?.end, "2026-12-06", result.text);
    assert.equal(review.account, undefined);
  }
});

test("a style review explains recorded decisions and opens the source month's evidence even after renumbering", async () => {
  const answer = await ask("根据最近两个月的操作，分析一下我的投资风格");
  const card = data(answer);
  assert.equal(card.view, "style");
  assert.deepEqual(
    card.groups.map((g) => g.title),
    ["2026-12", "2026-11"]
  );
  assert.equal(card.total, 16);
  assert.ok(answer.text.includes("买入或申购 14 笔"));
  assert.ok(answer.text.includes("去重后涉及 15 笔"));
  assert.ok(answer.text.includes("方向"));
  assert.ok(!answer.text.includes("模拟拆单核对"));
  const previous = await ask("G2", answer);
  const selected = await ask("E1的备注", previous);
  assert.equal(data(selected).evidence?.rows[0]?.sourceAccount, 2);
  assert.ok(selected.text.includes("模拟拆单核对"));
  const back = await ask("返回操作习惯", selected);
  assert.deepEqual(data(back), card);
  const scoped = await ask("只看账户2", back);
  assert.equal(data(scoped).view, "style");
  assert.equal(data(scoped).total, 1);
  assert.ok(scoped.text.includes("无法判断长期风格"));
  assert.equal(data(await ask("交易频率", scoped)).view, "days");
  const empty = await ask("上个月呢", scoped);
  assert.equal(data(empty).count, 0);
  assert.ok(empty.text.includes("没有可识别的交易"));
  const changed = structuredClone(card);
  const [top] = changed.groups;
  assert.ok(top);
  top.title = "2026-11";
  assert.equal(
    chatResponseSchema.safeParse({ ...answer, habits: changed }).success,
    false
  );
  const wrong = structuredClone(data(previous));
  const [row] = wrong.evidence?.rows ?? [];
  assert.ok(row);
  row.date = day;
  assert.equal(
    chatResponseSchema.safeParse({ ...previous, habits: wrong }).success,
    false
  );
});
test("past year style is a trailing year and never silently falls back to the selected month", async () => {
  const results = await Promise.all(
    [
      "根据我过去一年的交易，分析一下我的投资风格",
      "最近一年交易风格",
      "Analyze my investment style over the past year",
    ].map((q) => ask(q))
  );
  for (const answer of results) {
    assert.equal(answer.habits, undefined);
    assert.ok(answer.text.includes("2025-12-29 至 2026-12-28"), answer.text);
  }
  const thisYear = await ask("今年的交易风格");
  assert.ok(thisYear.text.includes("2026-01-01 至 2026-12-28"), thisYear.text);
  for (const item of await Promise.all(
    [
      "只看600123的交易风格",
      "分析上个月与本月的交易风格",
      "分析账户1和账户2的交易风格",
      "根据我的交易风格比较胜率",
    ].map((q) => ask(q))
  )) {
    assert.equal(item.habits, undefined, item.text);
  }
});

test("trailing years respect leap dates and ordinary investment style phrasing", async () => {
  for (const [end, start] of [
    ["2024-02-29", "2023-03-01"],
    ["2025-02-28", "2024-02-29"],
    ["2026-12-31", "2026-01-01"],
  ] as const) {
    const q = habitQuery("帮我分析下过去一年里的交易风格", recent, end);
    assert.ok(q && typeof q !== "string", String(q));
    assert.equal(q.period.start, start);
    assert.equal(q.period.end, end);
  }
  const reports = await Promise.all(
    [
      "分析我的投资风格",
      "复盘我的历史决策",
      "分析最近两个月的交易行为和决策质量",
      "全面分析一下我的投资风格",
    ].map((q) => ask(q))
  );
  for (const r of reports) {
    assert.equal(data(r).view, "style");
  }
});
