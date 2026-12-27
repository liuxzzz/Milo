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

type Trade = ThsHistoryAccount["transactions"][number];
const today = "2026-12-16";
const compare = "9月和11月哪些股票由盈转亏？";
const list = "B1 的同期交易流水";
const range = "11月30日到12月4日的交易流水";
const hidden = /fixture-|模拟同名账户|间隔月备注/u;
const references = /(?<!\w)L[1-9]\d*(?!\w)/gu;
const sourceRow = /#[1-9]\d*-[1-9]\d*/u;
const novemberSource = /2026-11(?![-\d])/u;
const originalQuantity = /数量\D*133(?!\d)/u;
const firstPage = ["L1", "L2", "L3", "L4", "L5", "L6"];

function trade(
  date: string,
  quantity: number,
  note: string,
  fee = "1.25"
): Trade {
  return {
    date,
    symbol: "000101",
    name: "青山工业",
    operation: "买入",
    quantity: String(quantity),
    price: "10",
    amount: String(-quantity * 10),
    fee,
    cost: null,
    note,
  };
}

function book(
  id: string,
  date: string,
  change: number,
  transactions: Trade[]
): ThsHistoryAccount {
  const profit = String(change);
  const items = [
    { symbol: "000101", name: "青山工业", market: "SZ", type: "stock", profit },
  ];
  return {
    externalId: `manual_id:fixture-${id}`,
    name: "模拟同名账户",
    kind: "stock",
    currency: "CNY",
    cash: null,
    cleared: [],
    sourceAsOf: null,
    profit,
    transactions,
    daily: [{ date, profit, asset: null, netAsset: null, netValue: null }],
    attribution: { total: profit, items, days: [{ date, profit, items }] },
  };
}
function month(through: string, accounts: ThsHistoryAccount[]): StoredThsMonth {
  return {
    ...thsMonthSchema.parse({ month: through.slice(0, 7), through, accounts }),
    revision: randomUUID(),
    importedAt: `${through}T09:00:00.000Z`,
  };
}

// The directory reorders two identically named accounts holding the same
// security. Original monthly row numbers deliberately differ from L numbers.
const september = month("2026-09-30", [
  book("B", "2026-09-28", -20, [trade("2026-09-28", 891, "其他账户前期")]),
  book("A", "2026-09-24", 12, [
    trade("2026-09-01", 111, "manual_id:fixture-A"),
    trade("2026-09-07", 112, "前期第二笔", "2.65"),
    trade("2026-09-15", 113, "前期第三笔"),
    trade("2026-09-20", 114, "前期第四笔"),
    trade("2026-09-24", 115, "前期第五笔"),
  ]),
]);
const october = month("2026-10-31", [
  book("A", "2026-10-21", 7000, [trade("2026-10-21", 892, "间隔月备注")]),
]);
const november = month("2026-11-30", [
  book("A", "2026-11-30", -7, [
    trade("2026-11-17", 131, "同日甲", "1.71"),
    trade("2026-11-17", 132, "同日乙", "1.72"),
    trade("2026-11-30", 133, "月底复核", "3.75"),
    {
      ...trade("2026-11-21", 893, "同月异码"),
      symbol: "600102",
      name: "海岸科技",
    },
  ]),
  book("B", "2026-11-18", 9, [trade("2026-11-18", 894, "其他账户后期")]),
]);
const december = month(today, [
  book("A", today, 5, [
    trade("2026-12-01", 141, "月初"),
    trade("2026-12-04", 142, "区间末日", "4.15"),
    trade("2026-12-12", 143, "区间之后"),
  ]),
  book("B", "2026-12-03", 1, [trade("2026-12-03", 241, "另一笔")]),
]);
const history = [september, october, november, december];
const never = () =>
  assert.fail("unexpected planner, snapshot or journal request");

async function ask(content: string, prior?: ChatResponse, months = history) {
  const request = chatRequestSchema.parse({
    local: true,
    historyMonth: december.month,
    review: prior?.review,
    messages: [{ role: "user", content }],
  });
  const answer = chatResponseSchema.parse(
    await localReview(
      request,
      {
        history: async (key) => months.find((m) => m.month === key) ?? null,
        historyRange: async (first, last) =>
          months.filter((m) => m.month >= first && m.month <= last),
        journal: never,
        snapshots: never,
        positionSnapshots: never,
        plan: never,
      },
      new AbortController().signal,
      today
    )
  );
  assert.doesNotMatch(JSON.stringify(answer), hidden);
  return answer;
}

function includes({ text }: ChatResponse, ...words: string[]) {
  for (const word of words) {
    assert.ok(text.includes(word), `missing ${word} in ${text}`);
  }
}
function ids({ text }: ChatResponse) {
  return [...new Set(text.match(references))];
}
function datedRows(answer: ChatResponse, labels: string[], dates: string[]) {
  assert.deepEqual(ids(answer), labels, answer.text);
  assert.equal(labels.length, dates.length);
  const lines = answer.text.split("\n");
  labels.forEach((label, i) => {
    const date = dates[i];
    assert.ok(date);
    assert.ok(
      lines.some((line) => line.includes(label) && line.includes(date)),
      answer.text
    );
  });
}
function noDetail(answer: ChatResponse) {
  assert.doesNotMatch(answer.text, sourceRow);
  assert.ok(
    !(answer.text.includes("月底复核") || answer.text.includes("前期第二笔")),
    answer.text
  );
}

test("direct B1 and a focused comparison lead to the same two windows and can return to the original security", async () => {
  const report = await ask(compare);
  includes(report, "B1", "000101", "由盈转亏");
  const focused = await ask("B1", report);
  const pages = await Promise.all([
    ask(list, report),
    ask("把这两段的买卖流水列出来", focused),
    ask(list, report, [september, november, december]),
  ]);
  for (const page of pages) {
    datedRows(page, firstPage, [
      "2026-11-30",
      "2026-11-17",
      "2026-11-17",
      "2026-09-24",
      "2026-09-20",
      "2026-09-15",
    ]);
    includes(page, "前期", "后期", "000101", "下一页");
    for (const excluded of [
      "2026-10-21",
      "2026-11-18",
      "2026-09-28",
      "2026-12-12",
      "600102",
      "月底复核",
    ]) {
      assert.ok(!page.text.includes(excluded), page.text);
    }
  }
  const [first] = pages;
  assert.ok(first);
  const detail = await ask("L1 的费用和备注", first);
  includes(detail, "2026-11-30", "#1-3", "000101", "3.75", "月底复核");
  assert.match(detail.text, novemberSource);
  assert.match(detail.text, originalQuantity);
  const notes = await ask("这笔的备注呢", detail);
  includes(notes, "#1-3", "月底复核", "3.75");
  const back = await ask("返回两期盈亏", notes);
  includes(back, "B1", "000101", "2026-09-01", "2026-11-30", "由盈转亏");
  assert.deepEqual(ids(back), []);
  noDetail(await ask("L1", back));
});

test("same-day rows remain distinct, and the next page rejects old L numbers while retaining the original monthly account number", async () => {
  const first = await ask(list, await ask(compare));
  const sameDay = await Promise.all(["L2", "L3"].map((q) => ask(q, first)));
  const a = sameDay.find((answer) => answer.text.includes("#1-1"));
  const b = sameDay.find((answer) => answer.text.includes("#1-2"));
  assert.ok(a && b && a !== b);
  includes(a, "2026-11-17", "同日甲", "131", "1.71");
  includes(b, "2026-11-17", "同日乙", "132", "1.72");
  assert.ok(!(a.text.includes("同日乙") || b.text.includes("同日甲")));
  const next = await ask("下一页", first);
  datedRows(next, ["L7", "L8"], ["2026-09-07", "2026-09-01"]);
  const item = await ask("L7", next);
  includes(item, "2026-09-07", "#2-2", "000101", "112", "2.65", "前期第二笔");
  const privateNote = await ask("L8 的备注", next);
  includes(privateNote, "2026-09-01", "#2-1", "隐藏");
  const invalid = await Promise.all([
    ask("L1", next),
    ask("L7", first),
    ask("L1 和 L2", first),
    ask("L1"),
  ]);
  for (const response of invalid) {
    noDetail(response);
  }
});

test("a single cross-month window clips both ends and explicitly switching to the selected month restores monthly references", async () => {
  const page = await ask(range);
  datedRows(
    page,
    ["L1", "L2", "L3", "L4"],
    ["2026-12-04", "2026-12-03", "2026-12-01", "2026-11-30"]
  );
  assert.ok(
    !(page.text.includes("2026-12-12") || page.text.includes("2026-11-21")),
    page.text
  );
  const selected = await ask("L1", page);
  includes(selected, "2026-12-04", "#1-2", "142", "4.15", "区间末日");
  const stale = await ask("L4", page, [
    { ...november, revision: randomUUID() },
    december,
  ]);
  includes(stale, "已更新");
  noDetail(stale);
  const monthPage = await ask("所选月交易流水", selected);
  includes(monthPage, "2026-12-12", "#1-3");
  assert.deepEqual(ids(monthPage), []);
  assert.ok(!monthPage.text.includes("2026-11-30"));
  const monthItem = await ask("#1-3", monthPage);
  includes(monthItem, "2026-12-12", "区间之后");
});

test("either monthly revision invalidates a B-to-L handoff, page navigation and selected row follow-ups", async () => {
  const report = await ask(compare);
  const page = await ask(list, report);
  const detail = await ask("L1", page);
  includes(detail, "月底复核");
  await Promise.all(
    [september, november].map(async (changed) => {
      const refreshed = history.map((m) =>
        m === changed ? { ...m, revision: randomUUID() } : m
      );
      const stale = await Promise.all([
        ask(list, report, refreshed),
        ask("下一页", page, refreshed),
        ask("L1", page, refreshed),
        ask("这笔的备注呢", detail, refreshed),
      ]);
      for (const answer of stale) {
        includes(answer, "已更新");
        noDetail(answer);
        assert.deepEqual(ids(answer), []);
      }
    })
  );
});

test("unknown filters, wrong codes and missing coverage never broaden into a ledger listing", async () => {
  const report = await ask(compare);
  const rejected = await Promise.all([
    ask("11月30日到12月4日的未知证券交易流水"),
    ask("11月30日到12月4日的0001011交易流水"),
    ask("11月30日到12月4日的账户99交易流水"),
    ask("B1 的未知证券同期交易流水", report),
    ask("B2 的同期交易流水", report),
  ]);
  for (const answer of rejected) {
    noDetail(answer);
    assert.ok(
      !(answer.text.includes("000101") || answer.text.includes("600102")),
      answer.text
    );
  }
  const incomplete = await ask(range, undefined, [december]);
  includes(incomplete, "2026-11", "同步");
  noDetail(incomplete);
});

test("a sole reversal supports a direct follow-up while incompatible references cannot expose its transaction", async () => {
  const report = await ask(compare);
  const page = await ask("同期交易流水", report);
  assert.deepEqual(page, await ask(list, report));
  const rejected = [
    "L1 的卖出金额",
    "L1 的基金费用",
    "L1 和 T2",
    "L1 最近一笔",
    "T2",
    "C1-1",
    "#1-3",
    "B1",
    "P1",
    "费用合计",
    "这笔手续费是多少",
  ];
  await Promise.all(
    rejected.map(async (q) => {
      const result = await ask(q, page);
      noDetail(result);
      assert.deepEqual(result.review, page.review, q);
    })
  );
  const picked = await ask("L1 买入金额", page);
  includes(picked, "月底复核", "#1-3");
  noDetail(await ask("这笔的手续费合计呢", picked));
  const mismatched = await ask("B1 的基金交易流水", report);
  assert.deepEqual(ids(mismatched), []);
});

test("switching the period or account retains the operation, and leaving a latest-day selection restores the whole list", async () => {
  const page = await ask("9月和11月的买入流水");
  const early = await ask("只看前期", page);
  const first = await ask("只看账户1", early);
  assert.ok(
    first.review?.kind === "ths" && first.review.windowRows,
    first.text
  );
  assert.equal(first.review.windowRows.side, "earlier");
  assert.equal(first.review.windowRows.operation, "买入");
  assert.equal(first.review.account, 1);
  assert.deepEqual(ids(first), ["L1", "L2", "L3", "L4", "L5"]);
  const latest = await ask("最近一笔", first);
  includes(latest, "#2-5", "前期第五笔");
  const more = await ask("返回列表", latest);
  assert.equal(more.text, first.text);
  const reset = await ask("两期全部交易流水", more);
  assert.ok(reset.review?.kind === "ths" && reset.review.windowRows);
  assert.equal(reset.review.windowRows.side, undefined);
  assert.equal(reset.review.windowRows.operation, undefined);
  includes(reset, "前期", "后期", "下一页");
});
