import assert from "node:assert/strict";
import test from "node:test";
import type {
  LedgerAccount,
  LedgerAccountList,
  LedgerHolding,
  ThsHistoryAccount,
} from "@milo/contracts";
import { selectPositionPoints } from "./ths-position-points.js";

const symbol = "000001";
const start = "2026-12-01";
const end = "2026-12-18";
const externalId = "fund_key:private";
const holding: LedgerHolding = {
  symbol,
  name: "青山工业",
  currency: "CNY",
  quantity: "80",
  costPrice: "9.812",
  marketValue: "777",
};
const cash = {
  startAsset: "800",
  endAsset: "1000",
  profit: null,
  bonus: null,
  moneyIn: null,
  moneyOut: null,
};
const trade = {
  symbol,
  name: holding.name,
  date: "2026-12-03",
  operation: "买入",
  quantity: "80",
  price: null,
  amount: null,
  fee: null,
  cost: null,
  note: null,
};
const book: ThsHistoryAccount = {
  externalId,
  name: "private-name",
  currency: "CNY",
  sourceAsOf: null,
  kind: "stock",
  transactions: [trade],
  cleared: [],
  profit: null,
  daily: [],
  cash,
};
const account: LedgerAccount = {
  externalId,
  name: "private-name",
  currency: "CNY",
  sourceAsOf: end,
  totalAsset: "1000.00",
  holdings: [holding],
  holdingsImported: true,
};
function snapshot(changes: Partial<LedgerAccount> = {}): LedgerAccountList {
  return {
    accounts: [{ ...account, ...changes }],
    importedAt: "2026-12-18T12:00:00.000Z",
    source: "ths",
  };
}
function day(date: string, asset: string | null) {
  return { date, asset, profit: null, netAsset: "1000", netValue: "1000" };
}
const input = {
  books: [book],
  snapshots: [snapshot()],
  start,
  end,
  through: end,
  symbol,
};
function one(changes: Partial<LedgerAccount>) {
  return selectPositionPoints({ ...input, snapshots: [snapshot(changes)] });
}
const privateText = /private/u;

test("latest import stays separate from monthly boundaries, including complete empty positions", () => {
  const current = {
    ...holding,
    quantity: "100",
    costPrice: "10",
    currency: "HKD",
  };
  const result = selectPositionPoints({
    ...input,
    snapshots: [
      {
        ...snapshot({ sourceAsOf: "2026-12-20", holdings: [current] }),
        importedAt: "2026-12-20T10:00:00Z",
      },
      snapshot(),
      snapshot({ sourceAsOf: "20261130", totalAsset: "800", holdings: [] }),
    ],
  });
  assert.deepEqual(result.latest?.point.holding, current);
  assert.equal(result.latest?.point.currency, "CNY");
  assert.equal(result.opening?.point.holding, null);
  assert.deepEqual(result.closing?.point.holding, holding);
  assert.equal(result.closing?.point.totalAsset, "1000.00");
  assert.deepEqual(result.notes, []);
  assert.doesNotMatch(JSON.stringify(result), privateText);
});

test("uses first and last reports only when their actual boundaries match", () => {
  const range = {
    ...input,
    start: "2026-11-01",
    books: [
      { ...book, transactions: [], cash: { ...cash, startAsset: "700" } },
      book,
    ],
    snapshots: [
      snapshot(),
      snapshot({ sourceAsOf: "2026-10-31", totalAsset: "700" }),
    ],
  };
  const points = selectPositionPoints(range);
  assert.equal(points.opening?.point.totalAsset, "700");
  assert.equal(points.closing?.point.totalAsset, "1000.00");
  for (const through of ["2026-12-17", "2026-12-31", "2027-01-01"]) {
    assert.equal(
      selectPositionPoints({ ...range, through }).closing,
      undefined
    );
  }
  assert.equal(
    selectPositionPoints({ ...range, books: [book] }).opening,
    undefined
  );
});

test("midmonth dates use exact previous-day and end-day asset only", () => {
  const range = {
    ...input,
    start: "2026-12-11",
    through: "2026-12-31",
    snapshots: [
      snapshot(),
      snapshot({ sourceAsOf: "2026/12/10", totalAsset: "800" }),
    ],
  };
  const missing = selectPositionPoints(range);
  assert.equal(missing.opening, undefined);
  assert.equal(missing.closing, undefined);
  const lookup = (daily: ThsHistoryAccount["daily"]) =>
    selectPositionPoints({ ...range, books: [{ ...book, daily }] });
  const points = lookup([day("2026-12-10", "800"), day(end, "1e3")]);
  assert.equal(points.opening?.point.totalAsset, "800");
  assert.ok(points.closing);
  const wrong = lookup([
    day("2026-12-09", "800"),
    day(start, "800"),
    day(end, null),
  ]);
  assert.equal(wrong.opening, undefined);
  assert.equal(wrong.closing, undefined);
});

test("Shanghai close rejects intraday clocks, early imports and impossible source times", () => {
  for (const sourceAsOf of [
    end,
    "20261218",
    `${end} 15:00`,
    `${end} 15:00:00`,
    `${end}T07:00:00Z`,
    `${end}T15:01:00+08:00`,
    `${end}T15:01:00+0800`,
  ]) {
    assert.equal(one({ sourceAsOf }).closing?.asOf, sourceAsOf);
  }
  for (const sourceAsOf of [
    `${end} 14:59:59`,
    `${end}T06:59Z`,
    `${end}T06:59:59Z`,
    "2026-12-17T17:00:00Z",
  ]) {
    const result = one({ sourceAsOf });
    assert.equal(result.latest?.asOf, sourceAsOf);
    assert.equal(result.closing, undefined);
  }
  const early = selectPositionPoints({
    ...input,
    snapshots: [{ ...snapshot(), importedAt: `${end}T06:59:00Z` }],
  });
  assert.equal(early.closing, undefined);
  for (const sourceAsOf of [
    null,
    "2026-02-30",
    `${end} 25:00:00`,
    `${end}T13:00:00Z`,
    `${end} private`,
  ]) {
    const result = one({ sourceAsOf });
    assert.equal(result.latest?.asOf, null);
    assert.equal(result.closing, undefined);
    assert.doesNotMatch(JSON.stringify(result), privateText);
  }
});

test("exact total assets require nonconflicting evidence and a compatible account currency", () => {
  const { totalAsset: _total, ...legacy } = account;
  const old = selectPositionPoints({
    ...input,
    snapshots: [{ ...snapshot(), accounts: [legacy] }],
  });
  assert.equal(old.closing, undefined);
  assert.equal(old.latest?.point.holding?.costPrice, holding.costPrice);
  assert.equal(one({ totalAsset: "1000.0000000000000001" }).closing, undefined);
  assert.equal(one({ currency: "USD" }).closing, undefined);
  assert.ok(one({ holdings: [{ ...holding, currency: "HKD" }] }).closing);
  const conflict = selectPositionPoints({
    ...input,
    books: [{ ...book, daily: [day(end, "999")] }],
  });
  assert.equal(conflict.closing, undefined);
  assert.equal(
    selectPositionPoints({ ...input, books: [{ ...book, cash: null }] })
      .closing,
    undefined
  );
});

test("rejects incomplete, ambiguous, foreign and CSV imports without falling back to a stale latest", () => {
  const invalid: LedgerAccountList[] = [
    { ...snapshot(), source: "csv" },
    { ...snapshot(), importedAt: null },
    { ...snapshot(), importedAt: "private" },
    snapshot({ externalId: "private-other" }),
    snapshot({ holdingsImported: false }),
    { ...snapshot(), accounts: [account, account] },
    snapshot({ holdings: [holding, holding] }),
    snapshot({ holdings: [{ ...holding, name: "另一证券" }] }),
    snapshot({ holdings: [{ ...holding, symbol: "000002" }] }),
    snapshot({ holdings: [holding, { ...holding, symbol: "000002" }] }),
  ];
  for (const source of invalid) {
    const current = selectPositionPoints({ ...input, snapshots: [source] });
    assert.equal(current.latest, undefined);
    assert.equal(current.closing, undefined);
    const older = selectPositionPoints({
      ...input,
      snapshots: [source, snapshot()],
    });
    assert.equal(older.latest, undefined);
    assert.deepEqual(older.closing?.point.holding, holding);
    assert.doesNotMatch(JSON.stringify(older), privateText);
  }
});

test("different accounts, funds and conflicting security identities cannot anchor positions", () => {
  const item = {
    symbol,
    name: "青山",
    type: "stock",
    market: "SZ",
    profit: null,
  };
  const attribution = (other: typeof item) => ({
    total: null,
    items: [item],
    days: [{ date: end, profit: null, items: [other] }],
  });
  const invalid: ThsHistoryAccount[][] = [
    [{ ...book, kind: "fund" }],
    [book, { ...book, externalId: "private-other" }],
    [{ ...book, transactions: [trade, { ...trade, name: "其他证券" }] }],
    [{ ...book, transactions: [trade, { ...trade, symbol: "000002" }] }],
    [{ ...book, attribution: attribution({ ...item, market: "SH" }) }],
    [{ ...book, attribution: attribution({ ...item, type: "bond" }) }],
  ];
  for (const books of invalid) {
    const result = selectPositionPoints({ ...input, books });
    assert.equal(result.latest, undefined);
    assert.equal(result.closing, undefined);
    assert.doesNotMatch(JSON.stringify(result), privateText);
  }
  assert.ok(
    selectPositionPoints({
      ...input,
      books: [{ ...book, attribution: attribution(item) }],
    }).closing
  );
});

test("two independently matched but contradictory end positions do not establish a closing balance", () => {
  const result = selectPositionPoints({
    ...input,
    snapshots: [snapshot(), snapshot({ holdings: [] })],
  });
  assert.equal(result.closing, undefined);
  assert.deepEqual(result.latest?.point.holding, holding);
});

test("snapshot-only securities also reject a conflicting name or code at the other endpoint", () => {
  const opening = { sourceAsOf: "2026-11-30", totalAsset: "800" };
  const lookup = (row: LedgerHolding) =>
    selectPositionPoints({
      ...input,
      books: [{ ...book, transactions: [] }],
      snapshots: [snapshot(), snapshot({ ...opening, holdings: [row] })],
    });
  assert.equal(lookup(holding).opening?.point.holding?.name, holding.name);
  assert.equal(lookup({ ...holding, symbol: "000002" }).opening, undefined);
  assert.equal(lookup({ ...holding, name: "另一证券" }).opening, undefined);
  assert.equal(
    lookup({ ...holding, symbol: "000002", name: "另一证券" }).opening?.point
      .holding,
    null
  );
});

test("repeated closing balances compare units and value exactly while preserving cost precision", () => {
  const duplicate = (changes: Partial<LedgerHolding>) =>
    snapshot({ holdings: [{ ...holding, ...changes }] });
  const equivalent = duplicate({ quantity: "80.00", marketValue: "7.770e2" });
  for (const snapshots of [
    [snapshot(), equivalent],
    [equivalent, snapshot()],
  ]) {
    const points = selectPositionPoints({ ...input, snapshots });
    assert.deepEqual(points.closing, points.latest);
    assert.ok(points.closing);
  }
  for (const changes of [
    { quantity: "80.00000000000000001" },
    { marketValue: "777.00000000000000001" },
    { quantity: null },
    { marketValue: "invalid" },
    { costPrice: "9.8120" },
    { costBasis: "784.96" },
    { currency: "HKD" },
  ]) {
    const result = selectPositionPoints({
      ...input,
      snapshots: [snapshot(), duplicate(changes)],
    });
    assert.equal(result.closing, undefined, JSON.stringify(changes));
  }
});

test("mainland closing time cannot certify other markets even if a domestic-looking code and assets match", () => {
  const sample = snapshot({ sourceAsOf: `${end}T15:25:00+08:00` });
  for (const market of ["HK", "HKEX", "US", "unknown"]) {
    const item = {
      symbol,
      name: holding.name,
      market,
      type: "stock",
      profit: "0",
    };
    const records = [
      { total: "0", items: [item], days: [] },
      {
        total: "0",
        items: [],
        days: [{ date: end, profit: "0", items: [item] }],
      },
    ];
    for (const attribution of records) {
      const value = selectPositionPoints({
        ...input,
        books: [{ ...book, attribution }],
        snapshots: [sample],
      });
      assert.equal(value.closing, undefined, market);
      assert.deepEqual(value.latest?.point.holding, holding);
      assert.ok(value.notes.join("").includes("收盘时点"));
    }
  }
  const foreign = selectPositionPoints({
    ...input,
    symbol: "00700",
    books: [{ ...book, transactions: [{ ...trade, symbol: "00700" }] }],
    snapshots: [snapshot({ holdings: [{ ...holding, symbol: "00700" }] })],
  });
  assert.ok(foreign.latest && !foreign.closing);
  assert.ok(selectPositionPoints({ ...input, snapshots: [sample] }).closing);
});

test("matching snapshots must agree on account currency even without a monthly currency", () => {
  const foreign = snapshot({ currency: "HKD" });
  for (const currency of ["CNY", null]) {
    for (const snapshots of [
      [snapshot(), foreign],
      [foreign, snapshot()],
    ]) {
      const points = selectPositionPoints({
        ...input,
        books: [{ ...book, currency }],
        snapshots,
      });
      assert.equal(points.closing, undefined);
      assert.equal(
        points.latest?.point.currency,
        snapshots[0]?.accounts[0]?.currency
      );
      assert.ok(points.notes.join("").includes("币种"));
    }
  }
});

test("currency conflicts outside the matched closing day and asset do not invalidate the close", () => {
  for (const other of [
    snapshot({ currency: "HKD", sourceAsOf: "2026-12-17" }),
    snapshot({ currency: "HKD", totalAsset: "1000.0000000000000001" }),
    snapshot({ currency: "HKD", sourceAsOf: `${end} 14:59:59` }),
  ]) {
    for (const snapshots of [
      [other, snapshot()],
      [snapshot(), other],
    ]) {
      const points = selectPositionPoints({ ...input, snapshots });
      assert.equal(points.closing?.point.currency, "CNY");
      assert.ok(!points.notes.join("").includes("币种"));
    }
  }
});

test("repeated snapshots preserve the source case without inferring missing currency", () => {
  const lower = snapshot({
    currency: "cny",
    holdings: [{ ...holding, currency: "cny" }],
  });
  const absent = snapshot({ currency: null });
  for (const snapshots of [
    [snapshot(), lower],
    [lower, snapshot()],
  ]) {
    const points = selectPositionPoints({ ...input, snapshots });
    assert.ok(points.closing);
    assert.deepEqual(points.closing, points.latest);
    assert.equal(
      points.closing.point.holding?.currency,
      snapshots[0]?.accounts[0]?.holdings[0]?.currency
    );
  }
  for (const snapshots of [
    [snapshot(), absent],
    [absent, snapshot()],
  ]) {
    const points = selectPositionPoints({ ...input, snapshots });
    assert.equal(points.closing?.point.currency, null);
    assert.deepEqual(points.closing?.point.holding, holding);
    assert.equal(
      points.latest?.point.currency,
      snapshots[0]?.accounts[0]?.currency
    );
  }
});

test("statement currency can contradict a closing snapshot but cannot supply missing currency", () => {
  const unknown = { ...book, currency: null };
  const opening = snapshot({ sourceAsOf: "2026-11-30", totalAsset: "800" });
  const conflict = selectPositionPoints({
    ...input,
    books: [{ ...unknown, statementCurrency: "USD" }],
    snapshots: [snapshot(), opening],
  });
  assert.ok(conflict.latest && !conflict.opening && !conflict.closing);
  assert.ok(conflict.notes.join("").includes("币种"));
  for (const currency of [null, "CNY"]) {
    const result = selectPositionPoints({
      ...input,
      books: [{ ...unknown, statementCurrency: "cny" }],
      snapshots: [snapshot({ currency }), opening],
    });
    assert.equal(result.opening?.point.currency, "CNY");
    assert.equal(result.closing?.point.currency, currency);
    assert.deepEqual(result.notes, []);
  }
});
