import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type InvestmentProfileSnapshot,
  periodicDigestSchema,
  periodicEditionSchema,
  type StoredThsMonth,
  type ThsHistoryAccount,
} from "@milo/contracts";
import { buildPeriodicDigest } from "./periodic-digest.js";

type Row = ThsHistoryAccount["transactions"][number];
type Day = NonNullable<ThsHistoryAccount["attribution"]>["days"][number];
const start = "2026-11-30";
const end = "2026-12-06";
const december = "2026-12-02";
const outside = "2026-12-09";
const importedAt = "2026-12-15T12:00:00.000Z";
const profile: InvestmentProfileSnapshot = {
  profile: {
    criteria: [
      "private-criterion",
      "每日交易不超过2笔",
      "每日交易不超过1笔，基金除外",
      "每月交易不超过２笔",
      "同一证券同日不双向交易",
      "每月交易不超过22笔",
    ].join("\n"),
    horizon: "private-horizon",
  },
  revision: randomUUID(),
};
const hidden =
  /private|sk-fixture|owner-id|alias-old|alias-new|账号|基金除外|123456789|98765/iu;

function row(date: string, operation = "买入"): Row {
  return {
    date,
    operation,
    quantity: "10",
    amount: "123456789",
    price: null,
    fee: null,
    cost: null,
    symbol: "000121",
    name: "private-trade",
    note: "sk-fixture-password",
  };
}
function item(symbol: string, profit: string | null) {
  return { symbol, profit, name: "private-name", market: "SZ", type: "stock" };
}
function day(
  date: string,
  profit: string,
  ...items: ReturnType<typeof item>[]
): Day {
  return {
    date,
    profit,
    items: items.length ? items : [item("00123", profit)],
  };
}
function book(
  days: Day[],
  transactions: Row[] = [],
  fund = false
): ThsHistoryAccount {
  return {
    name: days[0]?.date === start ? "alias-old" : "alias-new",
    externalId: fund ? "fund_key:private-fund" : "manual_id:owner-id",
    sourceAsOf: "private-asof",
    kind: fund ? "fund" : "stock",
    cleared: fund ? null : [],
    currency: fund ? "USD" : "cny",
    profit: "98765",
    transactions,
    daily: days.map(({ date, profit }) => ({
      date,
      profit,
      asset: null,
      netAsset: null,
      netValue: null,
    })),
    attribution: { days, items: [item("monthly", "98765")], total: "98765" },
    cash: null,
  };
}
function month(
  through: string,
  ...accounts: ThsHistoryAccount[]
): StoredThsMonth {
  return {
    month: through.slice(0, 7),
    through,
    accounts,
    importedAt,
    revision: randomUUID(),
  };
}
const firstStock = book(
  [day(start, "6", item("000121", "10.004"), item("000122", "-4.004"))],
  [row(start), row(start)]
);
const nextStock = book(
  [
    day(december, "1", item("000121", "2.004"), item("000122", "-1.004")),
    day(outside, "98765"),
  ],
  [row(december), row(december, "卖出"), row(december, "转入"), row(outside)]
);
const firstFund = book([day(start, "-2")], [], true);
const nextFund = book(
  [day(december, "1")],
  [row(december, "基金申购确认")],
  true
);
const first = month(start, firstFund, firstStock);
const next = month("2026-12-15", nextStock, nextFund);
const input = { start, end, months: [first, next], profile };

function read(options: Parameters<typeof buildPeriodicDigest>[0]) {
  const before = structuredClone(options);
  const report = periodicDigestSchema.parse(buildPeriodicDigest(options));
  assert.deepEqual(options, before);
  assert.doesNotMatch(JSON.stringify(report), hidden);
  return report;
}

test("weekly reports use in-range daily details and source account ordinals across a reordered directory", () => {
  const report = read(input);
  assert.equal(report.profileRevision, profile.revision);
  assert.deepEqual(
    report.sources,
    input.months.map(({ accounts: _, ...source }) => source)
  );
  periodicEditionSchema.parse({
    id: randomUUID(),
    revision: randomUUID(),
    start,
    end,
    cadence: "weekly",
    createdAt: importedAt,
    updatedAt: importedAt,
    readAt: null,
    alert: true,
    body: { kind: "ready", report },
  });
  const [stock, fund] = report.accounts;
  assert.ok(stock?.reconciled && fund?.reconciled);
  assert.deepEqual(
    report.accounts.map((a) => [
      a.number,
      a.kind,
      a.currency,
      a.days,
      a.profit,
      a.difference,
    ]),
    [
      [1, "stock", "CNY", 2, "7.00", "0.00"],
      [2, "fund", "USD", 2, "-1.00", "0.00"],
    ]
  );
  assert.deepEqual(stock.gain, {
    label: "000121 · SZ · stock",
    amount: "12.01",
  });
  assert.deepEqual(stock.loss, {
    label: "000122 · SZ · stock",
    amount: "-5.01",
  });
  assert.equal(fund.gain, null);
  assert.equal(fund.loss?.amount, "-1.00");
  assert.ok(stock.note.includes("2026-11 账户 2"));
  assert.ok(stock.note.includes("2026-12 账户 1"));
  assert.ok(stock.note.includes(december));
});

test("habit examples retain original rule ordinals and distinguish a confirmed excess from an unchecked partial month", () => {
  const { habits, warnings } = read(input);
  assert.ok(habits);
  const { examples, ...summary } = habits;
  assert.deepEqual(summary, {
    buys: 4,
    sells: 1,
    activeDays: 2,
    peak: { date: december, count: 3 },
    both: 1,
    repeated: 1,
    excluded: 1,
    checked: 3,
    skipped: 3,
    deviations: 3,
  });
  assert.deepEqual(
    examples.sort((a, b) => a.number - b.number),
    [
      {
        number: 2,
        kind: "day",
        date: december,
        count: 3,
        limit: 2,
        account: null,
      },
      {
        number: 4,
        kind: "month",
        date: "2026-12",
        count: 3,
        limit: 2,
        account: null,
      },
      {
        number: 5,
        kind: "both",
        date: december,
        count: 2,
        limit: null,
        account: 1,
      },
    ]
  );
  for (const phrase of ["整月", "生成时", "先后", "已排除"]) {
    assert.ok(warnings.some((w) => w.includes(phrase)));
  }
});

function monthly(account: ThsHistoryAccount, snapshot = profile) {
  return read({
    start: "2026-11-01",
    end: start,
    months: [month(start, account)],
    profile: snapshot,
  });
}

test("full months check monthly caps, limit repeated examples and preserve a cleared profile version", () => {
  const otherDate = "2026-11-15";
  const stock = {
    ...firstStock,
    transactions: [...firstStock.transactions, row(otherDate), row(otherDate)],
  };
  const summary = monthly(stock);
  assert.equal(summary.habits?.checked, 4);
  assert.equal(summary.habits?.skipped, 2);
  assert.equal(summary.habits?.examples[0]?.kind, "month");
  const many = monthly(stock, {
    revision: randomUUID(),
    profile: { horizon: "", criteria: "每日交易不超过1笔\n".repeat(8) },
  });
  assert.equal(many.habits?.deviations, 2);
  assert.equal(many.habits?.checked, 8);
  assert.deepEqual(
    many.habits.examples.map((e) => e.number),
    [1, 2, 3, 4, 5, 6]
  );
  const revision = randomUUID();
  const cleared = monthly(stock, { profile: null, revision });
  assert.equal(cleared.profileRevision, revision);
  assert.equal(cleared.habits?.checked, 0);
  assert.equal(cleared.habits?.deviations, 0);
});

test("changing the directory disables global habits without assigning partial earnings to a new or retyped account", () => {
  const changed = { ...firstFund, externalId: firstStock.externalId };
  for (const prior of [
    month(start, firstFund),
    month(start, firstFund, changed),
  ]) {
    const report = read({ ...input, months: [prior, next] });
    assert.equal(report.habits, null);
    assert.equal(report.accounts[0]?.profit, null);
    assert.equal(report.accounts[0]?.gain, null);
    assert.equal(report.accounts[1]?.profit, "-1.00");
    assert.ok(report.warnings.some((w) => w.includes("末月目录")));
  }
  const removed = read({
    ...input,
    months: [first, month(next.through, nextStock)],
  });
  assert.equal(removed.habits, null);
  assert.equal(removed.accounts.length, 1);
  assert.equal(removed.accounts[0]?.profit, "7.00");
});

test("unknown, changing and missing currencies are never silently merged as a known currency", () => {
  for (const currency of [null, "USD", "ZZZ"]) {
    const prior = month(start, firstFund, { ...firstStock, currency });
    const { accounts } = read({ ...input, months: [prior, next] });
    assert.equal(accounts[0]?.currency, null);
    assert.equal(accounts[0]?.profit, null);
    assert.ok(accounts[0]?.note.includes("币种"));
  }
  const [single] = monthly({ ...firstStock, currency: "ZZZ" }).accounts;
  assert.equal(single?.currency, null);
  assert.equal(single?.profit, "6.00");
  assert.ok(single.note.includes("币种"));
});

test("unexplained differences stay separate, and missing amounts or books never become zero earnings", () => {
  const partial = book([
    day(start, "7.50", item("XYZ", null), item("ABC", "2")),
  ]);
  const [result] = monthly(partial).accounts;
  assert.equal(result?.reconciled, false);
  assert.equal(result.profit, "7.50");
  assert.equal(result.gain?.amount, "2.00");
  assert.equal(result.difference, "5.50");
  assert.ok(result.note.includes("差额不分摊"));
  const empty = monthly(book([]));
  assert.equal(empty.accounts[0]?.profit, null);
  assert.equal(empty.accounts[0]?.gain, null);
  assert.equal(empty.accounts[0]?.difference, null);
  assert.equal(empty.habits?.peak, null);
  assert.equal(empty.habits?.checked, 0);
  const offset = book([
    day("2026-11-15", "2", item("AAA", "1")),
    day(start, "1", item("AAA", "2")),
  ]);
  const [different] = monthly(offset).accounts;
  assert.equal(different?.difference, "0.00");
  assert.equal(different.reconciled, false);
  assert.ok(different.note.includes("单日"));
});

test("security aliases, account identifiers and credential-like metadata are masked even on an earlier monthly book", () => {
  const malicious = book([
    day(start, "8", item("alias-old", "10"), item("owner-id", "-2")),
  ]);
  const altered = book([
    day(december, "1", { ...item("ABC", "1"), market: "sk-fixture" }),
  ]);
  const [result] = read({
    ...input,
    months: [month(start, malicious), month(next.through, altered)],
  }).accounts;
  assert.equal(result?.gain?.label, "品种标识已隐藏");
  assert.equal(result?.loss?.label, "品种标识已隐藏");
  const [credential] = monthly(
    book([day(start, "2", item("sk-fixture", "2"))])
  ).accounts;
  assert.equal(credential?.gain?.label, "品种标识已隐藏");
});

test("invalid coverage, source versions and duplicate identities fail with no disclosure", () => {
  for (const months of [
    [],
    [next],
    [first, first],
    [next, first],
    [first, next, next],
    [{ ...first, through: "2026-11-29" }, next],
    [first, month("2026-12-05", nextFund)],
    [first, { ...next, revision: first.revision }],
    [first, { ...next, importedAt: "private-bad" }],
    [first, month(next.through, nextStock, nextStock)],
    [first, month(next.through, firstStock, nextFund)],
  ]) {
    assert.throws(() => buildPeriodicDigest({ ...input, months }), {
      message: "月报来源无效或未完整覆盖报告区间。",
    });
  }
  assert.throws(
    () =>
      buildPeriodicDigest({
        ...input,
        profile: { ...profile, revision: null },
      }),
    { message: "无法核实当前投资原则的版本。" }
  );
});

test("a mixed-currency week withholds profit and contributors only for the affected account", () => {
  const { accounts, habits } = read({
    ...input,
    months: [
      month(start, firstFund, {
        ...firstStock,
        currency: null,
        statementCurrency: "USD",
      }),
      month(
        next.through,
        { ...nextStock, currency: null, statementCurrency: "CNY" },
        nextFund
      ),
    ],
  });
  const [stock, fund] = accounts;
  assert.ok(stock && fund);
  assert.equal(stock.profit, null);
  assert.equal(stock.gain, null);
  assert.equal(stock.loss, null);
  assert.equal(stock.reconciled, false);
  assert.ok(stock.note.includes("币种"));
  assert.equal(fund.profit, "-1.00");
  assert.deepEqual(habits, read(input).habits);
});

test("a daily edition selects one day from a longer ledger and keeps unreported days unknown", () => {
  const report = read({
    ...input,
    start: december,
    end: december,
    months: [next],
  });
  const edition = {
    id: randomUUID(),
    revision: randomUUID(),
    cadence: "daily",
    start: december,
    end: december,
    createdAt: importedAt,
    updatedAt: importedAt,
    readAt: null,
    alert: true,
    body: { kind: "ready", report },
  };
  periodicEditionSchema.parse(edition);
  assert.deepEqual(
    report.accounts.map((a) => [a.days, a.profit]),
    [
      [1, "1.00"],
      [1, "1.00"],
    ]
  );
  assert.equal(report.habits?.buys, 2);
  assert.equal(report.habits?.sells, 1);
  assert.equal(report.habits?.activeDays, 1);
  assert.ok(
    report.habits?.examples.some(
      (e) => e.kind === "day" && e.date === december && e.count === 3
    )
  );
  assert.ok(
    !periodicEditionSchema.safeParse({ ...edition, start: "2026-12-01" })
      .success
  );
  for (const change of [
    { accounts: report.accounts.map((a) => ({ ...a, days: 2 })) },
    { habits: { ...report.habits, activeDays: 2 } },
    { sources: report.sources.map((s) => ({ ...s, through: "2026-12-01" })) },
  ]) {
    assert.ok(
      !periodicEditionSchema.safeParse({
        ...edition,
        body: { kind: "ready", report: { ...report, ...change } },
      }).success
    );
  }
  const absent = read({ ...input, start: end, end, months: [next] });
  assert.ok(
    absent.accounts.every((a) => !a.days && a.profit === null && !a.reconciled)
  );
  assert.equal(absent.habits?.activeDays, 0);
  assert.equal(absent.habits?.deviations, 0);
});
