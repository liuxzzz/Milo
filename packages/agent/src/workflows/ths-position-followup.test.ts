import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type ChatResponse,
  chatRequestSchema,
  chatResponseSchema,
  type LedgerAccountList,
  ledgerAccountListSchema,
  type StoredThsMonth,
  type ThsHistoryAccount,
  thsMonthSchema,
} from "@milo/contracts";
import { localReview } from "./local-review.js";

const today = "2026-12-16";
const novemberEnd = "2026-11-30";
const a = "fund_key:private-a";
const b = "fund_key:private-b";
const reduced = { name: "云岭材料", symbol: "000101" };
const added = { name: "青山工业", symbol: "000102" };
const closed = { name: "海岸科技", symbol: "000103" };
const secondAdd = { name: "山河食品", symbol: "000104" };
const uncertain = { name: "东海电气", symbol: "000105" };
type Security = typeof added;
type Rows = ThsHistoryAccount["transactions"];

function trade(stock: Security, units: number, date = "2026-12-15") {
  return {
    ...stock,
    date,
    operation: units > 0 ? "买入" : "卖出",
    quantity: String(Math.abs(units)),
    price: "10",
    amount: String(-units * 10),
    fee: "0",
    cost: null,
    note: "private-note",
  };
}
function book(externalId: string, transactions: Rows): ThsHistoryAccount {
  return {
    externalId,
    transactions,
    name: "private-name",
    currency: "CNY",
    kind: "stock",
    sourceAsOf: null,
    daily: [],
    cleared: [],
    profit: null,
    cash: {
      startAsset: "1000",
      endAsset: "1000",
      moneyIn: null,
      moneyOut: null,
      bonus: null,
      profit: null,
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
    importedAt: `${through}T12:00:00.000Z`,
  };
}
function snapshot(
  date: string,
  externalId: string,
  ...positions: [Security, number | null][]
) {
  return ledgerAccountListSchema.parse({
    source: "ths",
    importedAt: `${date}T10:00:00.000Z`,
    accounts: [
      {
        externalId,
        name: "private-name",
        currency: "CNY",
        sourceAsOf: date,
        holdingsImported: true,
        totalAsset: "1000",
        holdings: positions.map(([stock, units]) => ({
          ...stock,
          currency: "CNY",
          quantity: units === null ? null : String(units),
          costPrice: "10",
          marketValue: units === null ? null : String(units * 10),
        })),
      },
    ],
  });
}
const december = month(
  today,
  book(a, [
    trade(reduced, -1),
    trade(added, 2),
    trade(closed, -5),
    trade(secondAdd, 3),
    trade(uncertain, 7),
  ])
);
const november = month(novemberEnd, book(a, [trade(closed, 3, "2026-11-05")]));
const snapshots = [
  snapshot(
    today,
    a,
    [reduced, 4],
    [added, 5],
    [secondAdd, 7],
    [uncertain, null]
  ),
  snapshot(
    novemberEnd,
    a,
    [reduced, 5],
    [added, 3],
    [closed, 5],
    [secondAdd, 4],
    [uncertain, null]
  ),
  snapshot(
    "2026-10-31",
    a,
    [reduced, 5],
    [added, 3],
    [closed, 2],
    [secondAdd, 4],
    [uncertain, null]
  ),
];
const never = () => assert.fail("unexpected external, CSV or portfolio access");
const hidden = /private|fund_key/u;
function session(anchor: StoredThsMonth, points: LedgerAccountList[]) {
  return async (question: string, prior?: ChatResponse) => {
    const request = chatRequestSchema.parse({
      local: true,
      historyMonth: anchor.month,
      messages: [{ role: "user", content: question }],
      review: prior?.review,
    });
    const response = chatResponseSchema.parse(
      await localReview(
        request,
        {
          history: () => Promise.resolve(anchor),
          historyRange: (start, end) =>
            Promise.resolve(
              [november, anchor].filter(
                (m) => m.month >= start && m.month <= end
              )
            ),
          positionSnapshots: (start, end) => {
            const before = new Date(Date.parse(start) - 86_400_000)
              .toISOString()
              .slice(0, 10);
            return Promise.resolve(
              points.filter(
                (p, i) =>
                  i === 0 ||
                  p.accounts.some(
                    ({ sourceAsOf }) =>
                      sourceAsOf === before || sourceAsOf === end
                  )
              )
            );
          },
          journal: never,
          snapshots: never,
          plan: never,
        },
        new AbortController().signal,
        today
      )
    );
    assert.doesNotMatch(JSON.stringify(response), hidden);
    return response;
  };
}
const ask = session(december, snapshots);
function scope(result: ChatResponse) {
  assert.ok(
    result.review?.kind === "ths" && result.review.view === "positions",
    result.text
  );
  return result.review;
}

test("a calendar-only name cannot select a different security sharing its code in another account", async () => {
  const other = { ...closed, symbol: added.symbol };
  const report = (stock: Security, market: string) => {
    const items = [{ ...stock, market, type: "stock", profit: "1" }];
    return { total: "1", items, days: [{ date: today, profit: "1", items }] };
  };
  const anchor = month(
    today,
    { ...book(a, []), attribution: report(added, "SZ") },
    { ...book(b, [trade(other, 2)]), attribution: report(other, "HK") }
  );
  const query = session(anchor, [
    snapshot(today, b, [other, 2]),
    snapshot(novemberEnd, b),
  ]);
  const conflict = await query("青山工业持仓");
  assert.ok(conflict.text.includes("账户"), conflict.text);
  assert.ok(
    !(conflict.text.includes(other.name) || conflict.text.includes("净买入")),
    conflict.text
  );
  const explicit = await query("账户2的海岸科技持仓", conflict);
  assert.equal(scope(explicit).account, 2);
  assert.equal(scope(explicit).symbol, other.symbol);
  assert.ok(
    explicit.text.includes(other.name) && explicit.text.includes("净买入 2")
  );
});

test("a present-tense follow-up on a historical holding shows its absence from the latest complete snapshot", async () => {
  const past = await ask("11月海岸科技持仓");
  assert.equal(scope(past).period?.end, novemberEnd);
  assert.equal(scope(past).symbol, closed.symbol);
  const current = await ask("目前还持有吗", past);
  assert.equal(scope(current).symbol, closed.symbol);
  assert.equal(scope(current).account, 1);
  for (const text of [closed.name, "最新快照", "未列出该证券", today]) {
    assert.ok(current.text.includes(text), current.text);
  }
  assert.ok(!current.text.includes(added.name), current.text);
});

const unverified =
  /未核实|未能核实|无法核实|无法确认|无法判定|无法判断|待核实/u;
test("explicit additions filter before numbering and P2 resolves within the verified subset", async () => {
  const list = await ask("本月哪些股票加仓了");
  assert.deepEqual(scope(list).position?.choices, [1, 2], list.text);
  assert.ok(
    list.text.includes(added.name) && list.text.includes(secondAdd.name)
  );
  assert.ok(
    !(list.text.includes(reduced.name) || list.text.includes(closed.name)),
    list.text
  );
  assert.match(list.text, unverified);
  const detail = await ask("P2", list);
  assert.equal(scope(detail).symbol, secondAdd.symbol);
  assert.ok(
    detail.text.includes("净买入 3") && detail.text.includes("4 → 7"),
    detail.text
  );
});

test("partial reductions exclude full sales, additions and unverified quantities", async () => {
  const reductions = await ask("本月哪些股票减仓了");
  assert.ok(reductions.text.includes(reduced.name), reductions.text);
  for (const stock of [added, closed, secondAdd]) {
    assert.ok(!reductions.text.includes(stock.name), reductions.text);
  }
  assert.match(reductions.text, unverified);
});

test("still-open positions include reductions that leave shares, excluding full sales", async () => {
  const held = await ask("本月未清仓股票");
  assert.deepEqual(scope(held).position?.choices, [1, 2, 3], held.text);
  for (const stock of [reduced, added, secondAdd]) {
    assert.ok(held.text.includes(stock.name), held.text);
  }
  assert.ok(!held.text.includes(closed.name), held.text);
  assert.match(held.text, unverified);
});

test("a general question retains the full list and verified net trades even without endpoint proof", async () => {
  const list = await ask("这周我到底加仓了吗？");
  assert.deepEqual(scope(list).position?.choices, [1, 2, 3, 4, 5]);
  for (const stock of [reduced, added, closed, secondAdd, uncertain]) {
    assert.ok(list.text.includes(stock.name), list.text);
  }
  assert.ok(list.text.includes("净买入 7") && list.text.includes("净卖出 5"));
  assert.match(list.text, unverified);
});

test("returning to a chart restores only the verified additions under their original P numbers", async () => {
  const list = await ask("本月哪些股票加仓了");
  assert.equal(list.positionChart?.kind, "list", list.text);
  const detail = await ask("P2", list);
  const back = await ask("返回仓位图", detail);
  assert.equal(scope(back).position?.filter, "加仓");
  assert.deepEqual(back.positionChart, list.positionChart);
  assert.equal(
    (await ask("P1", back)).positionChart?.items[0]?.symbol,
    added.symbol
  );
});
