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

const today = "2026-12-09";
const first = {
  symbol: "000101",
  name: "青山工业",
  type: "stock",
  market: "SZ",
  profit: "10000",
};
const second = {
  ...first,
  symbol: "600102",
  name: "海岸科技",
  market: "SH",
  profit: "-9000",
};
function day(date: string, a: number, b: number) {
  return {
    date,
    profit: String(a + b),
    items: [
      { ...first, profit: String(a) },
      { ...second, profit: String(b) },
    ],
  };
}
function book(id: string, days: ReturnType<typeof day>[]): ThsHistoryAccount {
  return {
    name: "private-name",
    externalId: `private-${id}`,
    kind: "stock",
    currency: "CNY",
    cash: null,
    cleared: [],
    sourceAsOf: null,
    profit: "1000",
    transactions: [],
    daily: days.map(({ date, profit }) => ({
      date,
      profit,
      asset: null,
      netAsset: null,
      netValue: null,
    })),
    attribution: { total: "1000", items: [first, second], days },
  };
}
function month(through: string, accounts: ThsHistoryAccount[]): StoredThsMonth {
  return {
    ...thsMonthSchema.parse({ month: through.slice(0, 7), through, accounts }),
    revision: randomUUID(),
    importedAt: `${through}T00:00:00.000Z`,
  };
}
const november = month("2026-11-30", [
  book("B", [day("2026-11-30", 20, -40)]),
  book("A", [day("2026-11-27", 800, 700), day("2026-11-30", -3, 2)]),
]);
const december = month(today, [
  book("A", [
    day("2026-12-01", 5, -4),
    day("2026-12-04", 1, 0),
    day("2026-12-07", -6, 8),
    day(today, 3, 5),
  ]),
  book("B", [day("2026-12-01", -20, 1), day(today, 6, -55)]),
]);
const never = () =>
  assert.fail("unexpected journal, holdings or model request");
const hidden = /private|10000|9000/u;
async function ask(
  question: string,
  prior?: ChatResponse,
  months = [november, december],
  anchor = december
) {
  const req = chatRequestSchema.parse({
    local: true,
    historyMonth: anchor.month,
    review: prior?.review,
    messages: [{ role: "user", content: question }],
  });
  const answer = chatResponseSchema.parse(
    await localReview(
      req,
      {
        history: () => Promise.resolve(anchor),
        historyRange: (start, end) =>
          Promise.resolve(
            months.filter((data) => data.month >= start && data.month <= end)
          ),
        journal: never,
        snapshots: never,
        plan: never,
      },
      new AbortController().signal,
      today
    )
  );
  assert.doesNotMatch(JSON.stringify(answer), hidden);
  return answer;
}
function scope(r: ChatResponse) {
  assert.ok(r.review?.kind === "ths" && r.review.period, r.text);
  return r.review;
}
function amounts(r: ChatResponse) {
  return r.charts?.map((c) => c.items.map((row) => row.amount));
}
test("this week and last week change dates while keeping directions, accounts, symbols and original display indices", async () => {
  const gain = await ask("这周主要赚在哪？");
  assert.deepEqual(amounts(gain), [["13"], ["6"]]);
  assert.equal(scope(gain).period?.start, "2026-12-07");
  assert.ok(gain.text.includes("2026-12-07 至 2026-12-09"));
  const prev = await ask("上周呢？", gain);
  assert.deepEqual(amounts(prev), [["3"]]);
  assert.deepEqual(scope(prev).period?.versions, [
    november.revision,
    december.revision,
  ]);
  assert.ok(prev.text.includes("2026-11-30 至 2026-12-06"));
  const loss = await ask("亏的呢", prev);
  assert.deepEqual(amounts(loss), [["-2"], ["-39"]]);
  const account = await ask("只看第一个账户呢", loss);
  assert.equal(scope(account).account, 1);
  assert.deepEqual(amounts(account), [["-2"]]);
  const one = await ask("只看青山工业", account);
  assert.deepEqual(amounts(one), [["3"]]);
  assert.equal(scope(one).symbol, first.symbol);
  const current = await ask("这周呢", one);
  assert.deepEqual(amounts(current), [["-3"]]);
  const follow = await ask("只看这只股票呢？", current);
  assert.deepEqual(amounts(follow), [["-3"]]);
  assert.equal(scope(follow).account, 1);
  assert.equal(scope(follow).symbol, first.symbol);
});
test("custom range, explicit day, single stock, previous month and no-record days never include other days", async () => {
  const custom = await ask("11月30日到12月1日的收益归因");
  assert.deepEqual(amounts(custom), [
    ["2", "-2"],
    ["-39", "0"],
  ]);
  const one = await ask("账户1的000101在2026-12-01赚了多少？");
  assert.deepEqual(amounts(one), [["5"]]);
  const before = await ask("上个月呢", one);
  assert.deepEqual(amounts(before), [["797"]]);
  assert.equal(scope(before).month, december.month);
  const none = await ask("昨天收益归因");
  assert.equal(none.charts, undefined);
  assert.ok(none.text.includes("没有") && none.text.includes("不按零"));
  const reset = await ask("所选月交易流水", custom);
  assert.equal(reset.review?.kind === "ths" && reset.review.view, "trades");
  assert.ok(reset.review?.kind === "ths" && !reset.review.period);
});
test("incomplete, missing, legacy and changed monthly evidence cannot silently become a shorter report", async () => {
  const incomplete = [
    [december],
    [{ ...november, through: "2026-11-29" }, december],
  ];
  const gaps = await Promise.all(
    incomplete.map((months) => ask("上周收益归因", undefined, months))
  );
  for (const response of gaps) {
    assert.equal(response.charts, undefined);
    assert.ok(
      response.text.includes("2026-11") && response.text.includes("同步")
    );
  }
  const annual = await ask("今年以来的收益归因");
  assert.ok(annual.text.includes("2026-01") && annual.text.includes("2026-10"));
  const legacy = structuredClone(november);
  for (const a of legacy.accounts) {
    for (const d of a.attribution?.days ?? []) {
      d.items = undefined;
    }
  }
  const old = await ask("上周收益归因", undefined, [legacy, december]);
  assert.equal(old.charts, undefined);
  assert.ok(old.text.includes("重新同步"));
  const prev = await ask("上周收益归因");
  const changed = [{ ...november, revision: randomUUID() }, december];
  const repeats = await Promise.all(
    ["亏的呢", "下一页", "这周呢"].map((q) => ask(q, prev, changed))
  );
  for (const response of repeats) {
    assert.equal(response.charts, undefined);
    assert.equal(response.review, undefined);
    assert.ok(response.text.includes("已更新"));
  }
});
test("two explicit weeks use separate monthly revisions and exact signed comparison amounts", async () => {
  const both = await ask("上周和这周收益归因");
  assert.ok(both.review?.kind === "ths" && both.review.comparison, both.text);
  assert.deepEqual(both.review.comparison.earlier.versions, [
    november.revision,
    december.revision,
  ]);
  assert.deepEqual(both.review.comparison.later.versions, [december.revision]);
  assert.deepEqual(
    both.charts?.map((chart) =>
      chart.items.map((item) => [item.previous, item.amount])
    ),
    [
      [
        ["-2", "13"],
        ["3", "-3"],
      ],
      [
        ["-39", "-55"],
        ["0", "6"],
      ],
    ]
  );
});

test("only unambiguous requests can yield a scoped chart", async () => {
  const unsupported = [
    "上周和这周和上周收益归因",
    "本周未知证券收益",
    "本周0001011收益",
    "上周的收益率",
    "上周只看这只股票",
    "本周账户99的收益",
    "上周交易流水",
    "上周五收益",
  ];
  await Promise.all(
    unsupported.map(async (q) => {
      const response = await ask(q);
      assert.equal(response.charts, undefined, q);
      assert.ok(!response.text.includes("核对一致"), q);
    })
  );
  const collision = structuredClone(november);
  const item = collision.accounts.at(-1)?.attribution?.days.at(-1)?.items?.[0];
  assert.ok(item);
  item.market = "HK";
  const conflict = await ask("上周青山工业的收益", undefined, [
    collision,
    december,
  ]);
  assert.equal(conflict.charts, undefined);
  assert.ok(conflict.text.includes("多个市场"));
});
function annualHistory() {
  return Array.from({ length: 12 }, (_, i) => {
    const through = new Date(Date.UTC(2025, i + 1, 0))
      .toISOString()
      .slice(0, 10);
    return month(through, [
      book("B", [day(through, 1, -2)]),
      book("A", [day(through, 4, 5)]),
    ]);
  });
}
test("a full year uses the twelve ordered revisions, not the anchor's account ordering or amounts", async () => {
  const history = annualHistory();
  const report = await ask("去年第一个账户的收益归因", undefined, history);
  assert.deepEqual(amounts(report), [["60", "48"]]);
  assert.equal(scope(report).period?.versions.length, 12);
  assert.equal(report.charts?.[0]?.currency, "账户 1 · CNY");
});
test("annual net amounts include both gains and losses on the requested account", async () => {
  const history = annualHistory();
  const questions = [
    "去年账户2的总收益是多少",
    "账户2去年净赚了多少钱",
    "去年一整年账户2净亏了多少",
    "2025年度账户2累计盈亏",
    "账户2去年全年一共赚了多少",
    "去年账户2总共赚了多少钱",
    "去年账户二一共净赚了多少钱",
  ];
  await Promise.all(
    questions.map(async (q) => {
      const report = await ask(q, undefined, history);
      assert.deepEqual(amounts(report), [["12", "-24"]], q + report.text);
      assert.equal(scope(report).direction, undefined);
      assert.equal(scope(report).account, 2);
      assert.equal(scope(report).period?.versions.length, 12);
      assert.ok(report.text.includes("-12.00"));
    })
  );
});
test("whole-year questions retain instrument names and reject missing or ambiguous evidence", async () => {
  const history = annualHistory();
  const review = await ask("去年全年复盘", undefined, history);
  assert.deepEqual(amounts(review), [
    ["60", "48"],
    ["12", "-24"],
  ]);
  const one = await ask("2025年度账户2青山工业的总收益", review, history);
  assert.equal(scope(one).symbol, first.symbol);
  assert.deepEqual(amounts(one), [["12"]]);
  const invalid = [
    "去年全年的未知证券总收益",
    "去年净赚了多少收益率",
    "2025年度总收益率",
    "2025年度下半年总收益",
    "全年复盘",
  ];
  await Promise.all(
    invalid.map(async (q) => {
      const answer = await ask(q, undefined, history);
      assert.equal(answer.charts, undefined, q);
      assert.equal(answer.review, undefined, q);
    })
  );
  const missing = await ask("今年净赚了多少");
  assert.equal(missing.charts, undefined);
  assert.ok(missing.text.includes("2026-01") && missing.text.includes("同步"));
});
test("a paginated answer only reads daily rows in the pinned period", async () => {
  const source = structuredClone(december);
  const items = source.accounts[0]?.attribution?.days.at(-1)?.items;
  assert.ok(items);
  for (let i = 0; i < 7; i += 1) {
    items.push({
      ...first,
      symbol: `X${i}`,
      name: `品种${i}`,
      profit: String(i),
    });
  }
  const result = await ask("今天账户1收益归因", undefined, [source], source);
  assert.equal(result.charts?.[0]?.items.length, 6);
  const page = await ask("下一页", result, [source], source);
  assert.equal(page.charts?.[0]?.items.length, 3);
  assert.deepEqual(scope(page).period, scope(result).period);
  assert.ok(page.text.includes("未解释差额"));
});

test("an independent question drops earlier filters while a scope-only follow-up keeps them", async () => {
  const focused = await ask("上周账户1青山工业的收益");
  assert.equal(scope(focused).symbol, first.symbol);
  const independent = await ask("这周账户2的盈亏", focused);
  assert.deepEqual(amounts(independent), [["6", "-55"]]);
  assert.equal(scope(independent).symbol, undefined);
  const net = await ask("这周我赚了多少钱？", independent);
  assert.deepEqual(amounts(net), [
    ["13", "-3"],
    ["6", "-55"],
  ]);
  assert.ok(net.text.includes("-49.00"));
  assert.ok(net.text.indexOf("-49.00") < net.text.indexOf("盈利 6"));
  const since = await ask("本月以来的收益归因");
  assert.equal(scope(since).period?.start, "2026-12-01");
  assert.deepEqual(amounts(since), [
    ["9", "3"],
    ["-54", "-14"],
  ]);
});

test("explicit historical account numbers cannot be reused for a different identity", async () => {
  const nov = month("2026-11-30", [
    ...november.accounts,
    book("C", [day("2026-11-30", 30, -15)]),
  ]);
  const oct = month("2026-10-31", [book("D", [day("2026-10-06", 9, -5)])]);
  const history = [oct, nov, december];
  const listing = await ask("11月收益归因", undefined, history);
  const mismatch = await ask("10月账户3呢", listing, history);
  assert.equal(mismatch.charts, undefined);
  assert.ok(mismatch.text.includes("序号发生变化"));
  const specific = await ask("只看账户3", listing, history);
  assert.deepEqual(amounts(specific), [["30", "-15"]]);
  const changed = await ask("10月所有账户的收益归因", specific, history);
  assert.deepEqual(amounts(changed), [["9", "-5"]]);
});

test("stock account, instrument type and same-code markets are independent of each other", async () => {
  const source = structuredClone(december);
  const rows = source.accounts[0]?.attribution?.days;
  assert.ok(rows?.[0]?.items?.[0] && rows.at(-1)?.items);
  rows[0].items[0].market = "HK";
  const latest = rows.at(-1);
  assert.ok(latest?.items);
  latest.items.push({
    ...first,
    name: "现金管理基金",
    symbol: "555555",
    profit: "100",
    type: "fund",
  });
  const query = (text: string) => ask(text, undefined, [source], source);
  const stock = await query("今天账户1哪只股票赚得最多");
  assert.deepEqual(amounts(stock), [["5", "3"]]);
  const fund = await query("今天基金收益归因");
  assert.deepEqual(amounts(fund), [["100"]]);
  assert.deepEqual(amounts(await query("今天现金管理基金的收益归因")), [
    ["100"],
  ]);
  assert.deepEqual(amounts(await query("今天账户1青山工业的收益归因")), [
    ["3"],
  ]);
  assert.deepEqual(amounts(await query("今天股票账户1收益归因")), [
    ["100", "5", "3"],
  ]);
  const ambiguous = await query("本月以来青山工业的收益");
  assert.equal(ambiguous.charts, undefined);
  assert.ok(ambiguous.text.includes("多个市场"));
});

test("three separately named weeks route to a chronological trend", async () => {
  const result = await ask("上周和这周和上上周收益归因");
  assert.deepEqual(
    result.charts?.[0]?.trendPeriods?.map((p) => p.start),
    ["2026-11-23", "2026-11-30", "2026-12-07"]
  );
  assert.equal(result.charts?.[0]?.title, "多期盈亏贡献");
});
