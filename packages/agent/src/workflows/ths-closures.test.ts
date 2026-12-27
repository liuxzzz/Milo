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

const id = "manual_id:private-A";
const other = "manual_id:private-B";
const stock = { symbol: "001234", name: "青山制造" };
const side = { symbol: "600222", name: "海岸科技" };
const firstNote = "估值回落，重新分批建仓";
const lastNote = "突破失败，按纪律退出";
const groupNote = "两次清仓合并记录，先分批止盈，后突破止损";
const privateData = /private-|合成证券户|"998877"|另一组合|独立组合/u;
const total = /(?<![\d.-])88\.00(?!\d)/u;
const last = "最近一次清仓";
const compare = "对比最近3次清仓";
const all = "对比最近4次清仓";
const direct = "账户1 001234 最近3次清仓对比";
const never = () => assert.fail("Unexpected planner, holdings or journal read");

function fill(
  date: string,
  shares: number,
  price: number,
  fee: number,
  note: string,
  security = stock
) {
  return {
    ...security,
    date,
    operation: shares > 0 ? "买入" : "卖出",
    quantity: String(Math.abs(shares)),
    price: String(price),
    fee: String(fee),
    amount: String(-shares * price - fee),
    cost: "998877",
    note,
  };
}

function closed(
  openDate: string,
  closeDate: string,
  profit: number,
  fee: number,
  note: string,
  cycleCount = 1,
  security = stock
) {
  return {
    ...security,
    openDate,
    closeDate,
    cycleCount,
    note,
    profit: String(profit),
    fee: String(fee),
    buyPrice: null,
    sellPrice: null,
  };
}

function book(
  externalId: string,
  transactions: ThsHistoryAccount["transactions"] = [],
  closing?: ReturnType<typeof closed>,
  changes: number[] = []
): ThsHistoryAccount {
  const profit = String(changes.reduce((n, value) => n + value, 0));
  const items = (value: string) =>
    closing
      ? [
          {
            name: closing.name,
            symbol: closing.symbol,
            type: "stock",
            market: closing.symbol.startsWith("6") ? "SH" : "SZ",
            profit: value,
          },
        ]
      : [];
  const daily = transactions.map(({ date }, i) => ({
    date,
    profit: String(changes[i]),
    asset: null,
    netAsset: null,
    netValue: null,
  }));
  return {
    name: "合成证券户",
    externalId,
    currency: "CNY",
    kind: "stock",
    sourceAsOf: null,
    profit,
    cash: null,
    daily,
    transactions: [...transactions].reverse(),
    cleared: closing ? [closing] : [],
    attribution: {
      total: profit,
      items: items(profit),
      days: daily.map((row) => ({
        date: row.date,
        profit: row.profit,
        items: items(row.profit),
      })),
    },
  };
}

function month(
  through: string,
  ...accounts: ThsHistoryAccount[]
): StoredThsMonth {
  return {
    ...thsMonthSchema.parse({ month: through.slice(0, 7), through, accounts }),
    revision: randomUUID(),
    importedAt: `${through}T09:00:00.000Z`,
  };
}

// All directories contain identically named accounts. In October even the
// security is the same, and account 1's closing is more recent than ours.
const september = month(
  "2026-09-30",
  book(
    id,
    [
      fill("2026-09-07", 100, 8, 1, "订单改善，小仓试买"),
      fill("2026-09-16", -100, 9, 1, "到达目标价，兑现收益"),
    ],
    closed("2026-09-07", "2026-09-16", 98, 2, "按最初计划止盈"),
    [-1, 99]
  ),
  book(other)
);
const distractor = book(
  other,
  [
    fill("2026-10-13", 100, 10, 1, "另一组合试买"),
    fill("2026-10-23", -100, 16, 1, "另一组合退出"),
  ],
  closed("2026-10-13", "2026-10-23", 598, 2, "独立组合"),
  [-1, 599]
);
function octoberReport(corrected: boolean) {
  return month(
    "2026-10-31",
    distractor,
    book(
      id,
      [
        fill("2026-10-12", 200, 10, 2, "季报前扩大初始仓位"),
        fill(
          "2026-10-20",
          -200,
          corrected ? 9.5 : 9,
          3,
          "回款低于预期，执行止损"
        ),
        fill("2026-10-29", 100, 10, 1, firstNote),
      ],
      closed(
        "2026-10-12",
        "2026-10-20",
        corrected ? -105 : -205,
        5,
        "复盘发现初始仓位偏大"
      ),
      [-2, corrected ? -103 : -203, -1]
    )
  );
}
const october = octoberReport(false);
const grouped = closed("2026-10-29", "2026-11-27", 293, 7, groupNote, 2);
// The opening fee was charged in October. November's calendar profit of
// 294 must never be used in place of the two complete round trips.
const target = book(
  id,
  [
    fill("2026-11-02", 100, 12, 1, "另一组合 private-B 的备忘"),
    fill("2026-11-05", -100, 14, 1, "涨到目标区间，先卖一半"),
    fill("2026-11-10", -100, 12, 1, "跌破保护价，卖出余仓"),
    fill("2026-11-19", 100, 14, 1, "放量突破后重新买入"),
    fill("2026-11-27", -100, 13, 2, lastNote),
  ],
  grouped,
  [199, 399, -201, -1, -102]
);
const unrelated = book(
  other,
  [
    fill("2026-11-12", 100, 20, 1, "另一组合试买", side),
    fill("2026-11-24", -100, 21.5, 1, "另一组合退出", side),
  ],
  closed("2026-11-12", "2026-11-24", 148, 2, "独立组合", 1, side),
  [-1, 149]
);
const november = month("2026-11-30", target, unrelated);
const history = [september, october, november];

async function ask(content: string, prior?: ChatResponse, months = history) {
  const request = chatRequestSchema.parse({
    local: true,
    historyMonth: november.month,
    review: prior?.review,
    messages: [{ role: "user", content }],
  });
  const response = await localReview(
    request,
    {
      history: async (key) => months.find((m) => m.month === key) ?? null,
      historyRange: async (a, b) =>
        months.filter((m) => a <= m.month && m.month <= b),
      plan: never,
      snapshots: never,
      positionSnapshots: never,
      journal: never,
    },
    new AbortController().signal,
    "2026-12-16"
  );
  assert.doesNotMatch(JSON.stringify(response), privateData);
  assert.ok(!response.text.includes("998877"), response.text);
  return chatResponseSchema.parse(response);
}

function scope({ review, text }: ChatResponse) {
  assert.ok(review?.kind === "ths" && review.closures, text);
  assert.equal(review.month, november.month);
  return review.closures;
}

// Newest first. K ordinals change with the cutoff, C and T ordinals do not.
const expected = [
  ["C1-1", 2, "2026-11-19", "2026-11-27", 8, 1, 1, -103, 3],
  ["C1-1", 1, "2026-10-29", "2026-11-10", 12, 2, 2, 396, 4],
  ["C2-1", 1, "2026-10-12", "2026-10-20", 8, 1, 1, -205, 5],
  ["C1-1", 1, "2026-09-07", "2026-09-16", 9, 1, 1, 98, 2],
];

function checkCard(answer: ChatResponse, first = 0, limit = 3) {
  const state = scope(answer);
  const { closures: card, text } = answer;
  assert.ok(card, text);
  assert.equal(card.limit, limit);
  assert.equal(card.currency, "CNY");
  const rows = expected.slice(first, first + limit);
  assert.deepEqual(
    state.choices,
    rows.map((_, i) => `K${i + 1}`)
  );
  assert.equal(state.selected, undefined);
  assert.equal(state.cutoff, rows[0]?.[3]);
  assert.deepEqual(
    card.items.map((row) => [
      row.source,
      row.cycleNumber,
      row.openDate,
      row.closeDate,
      row.days,
      row.buys,
      row.sells,
      Number(row.profit),
      Number(row.fee),
    ]),
    rows,
    text
  );
  assert.ok(!(text.includes("598.00") || text.includes("600222")), text);
  return state;
}

test("the last three closings span two months and split one provider row into two verified cycles", async () => {
  const recent = await ask(last);
  assert.ok(
    recent.review?.kind === "ths" && recent.review.cycle?.cycleNumber === 2,
    recent.text
  );
  const result = await ask(compare, recent);
  const state = checkCard(result);
  assert.deepEqual(state.history.versions, [
    october.revision,
    november.revision,
  ]);
  assert.equal(state.account, 1);
  assert.equal(state.index, 1);
  assert.match(result.text, total);
  assert.ok(result.text.includes("-499.00"), result.text);
  const explicit = await ask(direct);
  checkCard(explicit);
  assert.deepEqual(explicit.closures, result.closures);
  const four = await ask(all, result);
  assert.deepEqual(
    checkCard(four, 0, 4).history.versions,
    history.map((m) => m.revision)
  );
});

test("K1 and K2 keep the provider group's original T numbers, source account and note ownership", async () => {
  const result = await ask(compare, await ask(last));
  const latest = await ask("K1", result);
  assert.equal(scope(latest).selected, "K1");
  assert.equal(scope(latest).replay?.cycleNumber, 2);
  assert.ok(
    latest.text.includes(lastNote) && latest.text.includes(groupNote),
    latest.text
  );
  assert.ok(!latest.text.includes(firstNote), latest.text);
  const earlier = await ask("K2", result);
  assert.equal(scope(earlier).selected, "K2");
  assert.equal(scope(earlier).replay?.cycleNumber, 1);
  assert.ok(
    earlier.text.includes(firstNote) && !earlier.text.includes(lastNote),
    earlier.text
  );
  for (const answer of [latest, earlier]) {
    assert.equal(answer.timeline?.cycleCount, 2);
    assert.deepEqual(
      answer.timeline.items.map((t) => [
        t.ref,
        t.cycleNumber,
        t.account,
        t.realized,
      ]),
      [
        ["T1", 1, 2, undefined],
        ["T2", 1, 1, undefined],
        ["T3", 1, 1, "298.00"],
        ["T4", 1, 1, "98.00"],
        ["T5", 2, 1, undefined],
        ["T6", 2, 1, "-103.00"],
      ]
    );
  }
  const opening = await ask("T1", earlier);
  assert.equal(opening.timeline?.selected, "T1");
  assert.equal(scope(opening).replay?.step, 1);
  assert.ok(
    opening.text.includes("#2-1") && opening.text.includes(firstNote),
    opening.text
  );
  assert.ok(!opening.text.includes(groupNote), opening.text);
  const sensitive = await ask("T2", earlier);
  assert.equal(sensitive.timeline?.selected, "T2");
  assert.ok(sensitive.text.includes("隐藏"), sensitive.text);
  const back = await ask("返回清仓比较", opening);
  assert.deepEqual(back.closures, result.closures, back.text);
  const prior = await ask("K3", back);
  assert.equal(scope(prior).replay?.month, october.month);
  assert.equal(scope(prior).replay?.account, 2);
  assert.ok(
    prior.text.includes("复盘发现初始仓位偏大") &&
      !prior.text.includes(groupNote),
    prior.text
  );
});

test("the selected first segment becomes the cutoff even when its ledger row closes again later", async () => {
  const first = await ask("第1次清仓", await ask(last));
  const result = await ask(compare, first);
  const state = checkCard(result, 1);
  assert.deepEqual(
    state.history.versions,
    history.map((m) => m.revision)
  );
  assert.ok(!result.text.includes(lastNote), result.text);
});

test("D references anchor to the original month's account and cannot include a later closing", async () => {
  const list = await ask("9月到11月账户1的清仓记录");
  const one = await ask("D1", list);
  const two = await ask("D2", list);
  checkCard(await ask(compare, one));
  const earlier = await ask(compare, two);
  const state = checkCard(earlier, 2);
  assert.equal(state.account, 2);
  assert.equal(state.index, 1);
  assert.deepEqual(state.history.versions, [
    september.revision,
    october.revision,
  ]);
  const detail = await ask("K1", earlier);
  assert.equal(scope(detail).replay?.month, october.month);
  assert.equal(detail.timeline?.items[0]?.account, 2);
  assert.equal(detail.timeline?.items[0]?.date, "2026-10-12");
});

test("D references from two separate dates follow the selected period's source account and cutoff", async () => {
  const list = await ask("10月20日和11月27日账户1的清仓记录");
  assert.ok(list.review?.kind === "ths" && list.review.comparison, list.text);
  const { earlier, later } = list.review.comparison;
  assert.deepEqual(
    [earlier.start, earlier.end, later.start, later.end],
    ["2026-10-20", "2026-10-20", "2026-11-27", "2026-11-27"]
  );
  const recent = await ask(compare, await ask("D1", list));
  const previous = await ask(compare, await ask("D2", list));
  assert.equal(checkCard(recent).account, 1);
  const state = checkCard(previous, 2);
  assert.equal(state.account, 2);
  assert.deepEqual(state.history.versions, [
    september.revision,
    october.revision,
  ]);
  assert.ok(!previous.text.includes(firstNote), previous.text);
});

test("a partial sale selected by L uses its own cycle's closing date while keeping the full reconciliation span", async () => {
  const sales = await ask("10月到11月账户1的卖出流水");
  const sale = await ask("L3 赚了多少", sales);
  assert.equal(sale.timeline?.selected, "T3", sale.text);
  const selected = sale.timeline.items.find((row) => row.ref === "T3");
  assert.equal(selected?.date, "2026-11-05");
  assert.equal(selected.realized, "298.00");
  const result = await ask(compare, sale);
  const state = checkCard(result, 1);
  assert.equal(state.cutoff, "2026-11-10");
  assert.equal(state.history.end, grouped.closeDate);
  assert.ok(!result.text.includes(lastNote), result.text);
});

test("monthly versions protect the displayed sample and drill-down without pinning unrelated earlier months", async () => {
  const three = await ask(compare, await ask(last));
  const four = await ask(all, three);
  const picked = await ask("K2", three);
  const octoberChanged = [september, octoberReport(true), november];
  const septemberChanged = [
    { ...september, revision: randomUUID() },
    october,
    november,
  ];
  const stillValid = await ask("K2", three, septemberChanged);
  assert.deepEqual(stillValid.timeline, picked.timeline);
  assert.equal(scope(stillValid).selected, "K2");
  const invalidated = await Promise.all([
    ask("K1", three, octoberChanged),
    ask("T1", picked, octoberChanged),
    ask("返回清仓比较", picked, octoberChanged),
    ask("K1", four, septemberChanged),
  ]);
  for (const stale of invalidated) {
    assert.ok(stale.text.includes("已更新"), stale.text);
    assert.equal(stale.review, undefined);
    assert.equal(stale.closures, undefined);
    assert.equal(stale.timeline, undefined);
    assert.ok(!stale.text.includes(firstNote));
  }
  const fresh = await ask(direct, undefined, octoberChanged);
  assert.equal(Number(fresh.closures?.items[2]?.profit), -105, fresh.text);
});

test("missing currency or a contradictory provider total cannot become verified per-cycle amounts", async () => {
  const unknown = history.map((m) => ({
    ...m,
    accounts: m.accounts.map((a) => ({ ...a, currency: null })),
  }));
  const incorrect = month(
    november.through,
    {
      ...target,
      cleared: [{ ...grouped, profit: "294" }],
    },
    unrelated
  );
  const unpriced = await ask(direct, undefined, unknown);
  const mismatched = await ask(direct, undefined, [
    september,
    october,
    incorrect,
  ]);
  for (const answer of [unpriced, mismatched]) {
    assert.doesNotMatch(answer.text, total);
    assert.ok(!answer.text.includes("-499.00"), answer.text);
    const rows = answer.closures?.items;
    assert.ok(rows && rows.length === 3, answer.text);
    for (const item of rows.slice(0, 2)) {
      assert.equal(item.profit, null);
      assert.equal(item.fee, null);
    }
  }
  assert.equal(unpriced.closures?.currency, null);
  assert.equal(unpriced.closures?.items[2]?.profit, null);
  assert.equal(Number(mismatched.closures?.items[2]?.profit), -205);
  assert.ok(unpriced.text.includes("币种"), unpriced.text);
  assert.ok(mismatched.text.includes("核对"), mismatched.text);
});

function checkBlocked(answer: ChatResponse, reason: string) {
  assert.ok(answer.text.includes(reason), answer.text);
  assert.equal(answer.closures, undefined);
  assert.equal(answer.timeline, undefined);
  assert.equal(answer.review, undefined);
  assert.doesNotMatch(answer.text, total);
  assert.ok(
    !(answer.text.includes(firstNote) || answer.text.includes(lastNote))
  );
}

test("a missing month, partial month or lookalike account cannot establish a cross-month position", async () => {
  const partial = month("2026-10-30", ...october.accounts);
  const lookalike = month(october.through, distractor);
  const [missing, short, wrong] = await Promise.all([
    ask(direct, undefined, [september, november]),
    ask(direct, undefined, [september, partial, november]),
    ask(direct, undefined, [september, lookalike, november]),
  ]);
  checkBlocked(missing, october.month);
  checkBlocked(short, october.month);
  checkBlocked(wrong, "账户");
});

test("an earlier gap stops the sample, but a verified empty month bridges it and stays pinned", async () => {
  const august = month(
    "2026-08-31",
    book(
      id,
      [
        fill("2026-08-03", 100, 8, 1, "试仓"),
        fill("2026-08-11", -100, 9, 1, "卖出"),
      ],
      closed("2026-08-03", "2026-08-11", 98, 2, "八月试仓"),
      [-1, 99]
    )
  );
  const query = "账户1 001234 最近4次清仓对比";
  const absent = month(september.through, book(other));
  const empty = month(september.through, book(id));
  const [missing, wrong, complete] = await Promise.all([
    ask(query, undefined, [august, october, november]),
    ask(query, undefined, [august, absent, october, november]),
    ask(query, undefined, [august, empty, october, november]),
  ]);
  const recent = await ask(direct);
  checkCard(recent);
  for (const short of [missing, wrong]) {
    assert.equal(short.closures?.limit, 4);
    assert.deepEqual(short.closures.items, recent.closures?.items);
    assert.deepEqual(scope(short).history.versions, [
      october.revision,
      november.revision,
    ]);
    assert.ok(short.text.includes(september.month), short.text);
    assert.ok(!short.text.includes(august.month), short.text);
  }
  assert.equal(
    complete.closures?.items[3]?.closeDate,
    "2026-08-11",
    complete.text
  );
  assert.deepEqual(
    scope(complete).history.versions,
    [august, empty, october, november].map((m) => m.revision)
  );
  const refreshed = await ask("K4", complete, [
    august,
    september,
    october,
    november,
  ]);
  checkBlocked(refreshed, "已更新");
});

test("same-code market conflicts in a single day or between separate holdings block comparison", async () => {
  const daily = structuredClone(target);
  const item = daily.attribution?.days[0]?.items?.[0];
  assert.ok(item);
  item.market = "SH";
  const mixed = month(november.through, daily, unrelated);
  checkBlocked(await ask(direct, undefined, [october, mixed]), "市场");

  const old = structuredClone(september.accounts[0]);
  assert.ok(old?.attribution);
  for (const row of [old.attribution, ...old.attribution.days]) {
    const instrument = row.items?.[0];
    assert.ok(instrument);
    instrument.market = "SH";
  }
  const months = [month(september.through, old), october, november];
  const three = await ask(direct, undefined, months);
  checkCard(three);
  checkBlocked(await ask(all, three, months), "市场");
});

test("an unassigned same-code trade between closings blocks comparison while unrelated trades and cash do not", async () => {
  const gap = fill("2026-10-22", 100, 10, 1, "两段持仓之间的买入");
  const transfer = {
    ...gap,
    name: null,
    symbol: null,
    quantity: null,
    price: null,
    cost: null,
    operation: "银证转入",
    amount: "1000",
    fee: "0",
    note: null,
  };
  function withMovements(...movements: ThsHistoryAccount["transactions"]) {
    const account = structuredClone(october.accounts[1]);
    assert.ok(account);
    account.transactions.splice(1, 0, ...movements);
    return ask(direct, undefined, [
      month(october.through, distractor, account),
      november,
    ]);
  }
  checkBlocked(await withMovements(gap), "同码流水");
  checkBlocked(await withMovements({ ...gap, symbol: null }), "缺少代码");
  checkCard(await withMovements({ ...gap, ...side }, transfer));
});

test("out-of-page or conflicting references cannot open a different month, security or account", async () => {
  const result = await ask(direct);
  checkCard(result);
  const invalid = await Promise.all([
    ask("K1"),
    ...["K4", "K1 和 K2", "账户2 K1", "9月 K2", "K2 600222", "K2 T1"].map((q) =>
      ask(q, result)
    ),
  ]);
  for (const answer of invalid) {
    assert.equal(answer.timeline, undefined, answer.text);
    assert.ok(
      !(answer.text.includes(firstNote) || answer.text.includes(lastNote)),
      answer.text
    );
  }
});

test("comparison requests allow Chinese sample sizes and keep ordinary single-cycle questions distinct", async () => {
  const original = await ask(last);
  const [three, two, pair, explicit, full, over, unsupported] =
    await Promise.all([
      ask("比较近几次清仓", original),
      ask("最近两次清仓的盈亏、费用和备注", original),
      ask("这次和上次清仓比", original),
      ask("最近一次清仓和上次比", original),
      ask("对比最近六次清仓", original),
      ask("对比最近7次清仓", original),
      ask("按收益率排名最近三次清仓", original),
    ]);
  checkCard(three);
  for (const answer of [two, pair, explicit]) {
    checkCard(answer, 0, 2);
  }
  checkCard(full, 0, 6);
  assert.ok(full.text.includes("2026-08"));
  assert.equal(over.closures, undefined);
  assert.ok(over.text.includes("2 到 6"));
  assert.equal(unsupported.closures, undefined);
  const choices = await ask(compare);
  assert.ok(
    choices.review?.kind === "ths" &&
      choices.review.clearChoices?.includes("C1-1"),
    choices.text
  );
  const chosen = await ask("C1-1", choices);
  checkCard(await ask(compare, chosen));
});

test("K selections retain the source row for amount questions, step notes and return actions, then release it for a new topic", async () => {
  const result = await ask(direct);
  const selected = await ask("K3", result);
  const profit = await ask("这次一共赚了多少", selected);
  assert.equal(scope(profit).selected, "K3");
  assert.ok(profit.text.includes("-205.00"), profit.text);
  const second = await ask("K2", profit);
  const detail = await ask("T1 备注", second);
  assert.equal(detail.timeline?.selected, "T1");
  assert.ok(detail.text.includes(firstNote));
  const reloaded = await ask("返回时间线", detail);
  assert.equal(reloaded.timeline?.selected, undefined);
  assert.equal(scope(reloaded).selected, "K2");
  const changed = await ask("第2次清仓", reloaded);
  assert.equal(scope(changed).replay?.cycleNumber, 2);
  assert.ok(changed.text.includes(lastNote));
  const complete = await ask("完整复盘", changed);
  assert.ok(
    complete.text.includes(firstNote) && complete.text.includes(lastNote)
  );
  assert.deepEqual(
    (await ask("返回清仓比较", complete)).closures,
    result.closures
  );
  const next = await ask("各账户盈亏", detail);
  assert.equal(next.closures, undefined);
  assert.equal(next.timeline, undefined);
  assert.ok(next.review?.kind === "ths" && !next.review.closures, next.text);
  const invalid = await Promise.all(
    ["T1 卖出盈亏", "T1 T3", "账户2 T1", "T7", "T3 申购", "T1 #1-1"].map((q) =>
      ask(q, second)
    )
  );
  for (const bad of invalid) {
    assert.equal(bad.timeline, undefined, bad.text);
    assert.ok(!bad.text.includes(firstNote));
  }
});

test("the original timeline keeps global T numbers over page changes and long notes stay bounded", async () => {
  const trades = Array.from({ length: 8 }, (_, i) =>
    fill(
      `2026-11-0${i + 1}`,
      i % 2 === 0 ? 100 : -100,
      10,
      1,
      "记".repeat(4096)
    )
  );
  const summary = closed("2026-11-01", "2026-11-08", -8, 8, "整行", 4);
  const report = month(
    november.through,
    book(
      id,
      trades,
      summary,
      trades.map(() => -1)
    )
  );
  const send = (q: string, prior?: ChatResponse) => ask(q, prior, [report]);
  const card = await send(direct);
  assert.ok(card.text.length < 3000, card.text.length.toString());
  assert.ok(!card.text.includes("整行"));
  const latest = await send("K1", card);
  assert.equal(latest.timeline?.items[0]?.ref, "T7");
  const first = await send("上一页", latest);
  assert.equal(first.timeline?.items[0]?.ref, "T1");
  const lastPage = await send("下一页", first);
  assert.deepEqual(lastPage.timeline, latest.timeline);
  const detail = await send("T8 备注", lastPage);
  assert.equal(detail.timeline?.selected, "T8");
  assert.ok(detail.text.includes("记".repeat(4096)));
  assert.deepEqual(
    (await send("返回时间线", detail)).timeline,
    lastPage.timeline
  );
  assert.deepEqual(
    (await send("返回清仓比较", detail)).closures,
    card.closures
  );
});

test("a close in an earlier month keeps the provider summary month, even when chosen as the cutoff", async () => {
  const earlier = month(
    october.through,
    book(
      id,
      [
        fill("2026-10-12", 200, 10, 2, "试买"),
        fill("2026-10-20", -200, 9, 3, "退出"),
      ],
      undefined,
      [-2, -203]
    )
  );
  const later = month(
    november.through,
    book(
      id,
      [
        fill("2026-11-19", 100, 14, 1, "重买"),
        fill("2026-11-27", -100, 13, 2, lastNote),
      ],
      closed("2026-10-12", "2026-11-27", -308, 8, groupNote, 2),
      [-1, -102]
    )
  );
  const send = (q: string, prior?: ChatResponse) =>
    ask(q, prior, [september, earlier, later]);
  const first = await send("第1次清仓", await send(last));
  const card = await send(compare, first);
  const state = scope(card);
  assert.equal(state.cutoff, "2026-10-20");
  assert.equal(state.history.end, "2026-11-27");
  assert.equal(card.closures?.items[0]?.sourceMonth, later.month);
  assert.equal(card.closures?.items[0]?.profit, "-205.00");
  assert.ok(!card.text.includes(lastNote));
  const original = await send("K1", card);
  assert.equal(scope(original).replay?.month, later.month);
  assert.equal(original.timeline?.items.length, 4);
  assert.deepEqual(
    (await send("返回清仓比较", original)).closures,
    card.closures
  );
});
