import assert from "node:assert/strict";
import test from "node:test";
import {
  holdingWatchResultSchema,
  type LedgerAccount,
  type LedgerAccountList,
  type LedgerHolding,
} from "@milo/contracts";
import { checkHoldingChanges } from "./holding-watch.js";
import {
  isHoldingWatchRequest,
  isPeriodicRequest,
} from "./periodic-calendar.js";

const rule = "单项持仓不超过50%";
function lot(
  symbol: string,
  quantity: string | null,
  marketValue: string | null,
  currency: string | null = "CNY"
): LedgerHolding {
  return { symbol, name: `样本${symbol}`, quantity, marketValue, currency };
}
function snapshot(
  day: string,
  holdings: LedgerHolding[],
  externalId = "manual_id:private-1"
): LedgerAccountList {
  return {
    source: "ths",
    importedAt: `2026-12-${day}T12:00:00.000Z`,
    accounts: [
      {
        externalId,
        holdingsImported: true,
        holdings,
        sourceAsOf: `2026-12-${day}`,
        name: "私人测试名称",
        currency: null,
      },
    ],
  };
}
function book(snapshotInput: LedgerAccountList): LedgerAccount {
  const [account] = snapshotInput.accounts;
  assert.ok(account);
  return account;
}
function check(
  previous: LedgerAccountList,
  current: LedgerAccountList,
  criteria = rule
) {
  return holdingWatchResultSchema.parse(
    checkHoldingChanges({
      previous,
      current,
      profile: criteria ? { horizon: "", criteria } : null,
    })
  );
}
const a = snapshot("01", [lot("X", "10", "50"), lot("Y", "20", "50")]);
const b = snapshot("02", [lot("X", "11", "60"), lot("Y", "20", "40")]);
test("a same-currency limit crossing and a quantity change are independent and never repeat just because a limit is still exceeded", () => {
  const next = check(a, b, `单只持仓上限55%\n${rule}`);
  assert.deepEqual(next.check, {
    status: "compared",
    compared: 1,
    skipped: 0,
    changes: 1,
    crossings: 1,
    limit: "checked",
  });
  assert.deepEqual(next.crossings, [
    {
      currency: "CNY",
      symbol: "X",
      name: "样本X",
      fund: false,
      before: "50",
      after: "60",
      limit: "50",
    },
  ]);
  assert.equal(next.changes[0]?.before, "10");
  assert.equal(next.changes[0]?.after, "11");
  const c = snapshot("03", [lot("Y", "20.0", "39"), lot("X", "11.0", "61")]);
  assert.deepEqual(check(b, c).changes, []);
  assert.deepEqual(check(b, c).crossings, []);
  assert.equal(check(a, b, "").check.limit, "none");
  const tiny = snapshot("02", [
    lot("X", "10", "50.000000000000000000000000000000000000000000000001"),
    lot("Y", "20", "50"),
  ]);
  const precise = check(a, tiny);
  assert.equal(precise.changes.length, 0);
  assert.equal(precise.crossings.length, 1);
  assert.notEqual(precise.crossings[0]?.after, "50");
  assert.ok(!JSON.stringify(next).includes("private-1"));
});
test("holding checks align account IDs, exclude empty or undated books, mask private text and never infer money from unknown currencies", () => {
  const old = snapshot("01", [lot("000001", "8", "50", null)]);
  const now = snapshot("02", [lot("000001", "12", "45", null)]);
  for (const row of [...book(old).holdings, ...book(now).holdings]) {
    row.name = "private-1";
  }
  const empty = book(snapshot("02", [], "fund:empty"));
  old.accounts.push({ ...empty, sourceAsOf: null });
  now.accounts.unshift(empty);
  const result = check(old, now);
  assert.deepEqual(result.check, {
    status: "compared",
    compared: 1,
    skipped: 1,
    changes: 1,
    crossings: 0,
    limit: "unavailable",
  });
  const [change] = result.changes;
  assert.equal(change?.account, 2);
  assert.equal(change?.currency, null);
  assert.equal(change?.name, null);
  assert.ok(!JSON.stringify(result).includes("private-1"));
  const before = { ...old, source: "csv" } as const;
  const after = { ...now, source: "csv" } as const;
  assert.equal(check(before, after).changes.length, 1);
});
test("a one-sided line describes only its listed quantity and cannot cause a weight crossing", () => {
  const listing = snapshot("02", [lot("Y", "20", "60"), lot("Z", "110", "40")]);
  const result = check(a, listing);
  assert.deepEqual(
    result.changes.map((c) => [c.symbol, c.before, c.after]),
    [
      ["Z", null, "110"],
      ["X", "10", null],
    ]
  );
  assert.equal(result.check.limit, "unavailable");
  assert.deepEqual(result.crossings, []);
});
test("out-of-order, invalid, empty, inconsistent, zero and uncertain rows do not imply trades", () => {
  const source = book(b);
  const x = lot("X", "30", "131");
  for (const changes of [
    { sourceAsOf: null },
    { sourceAsOf: "2026-12-01" },
    { sourceAsOf: "2026-11-30" },
    { sourceAsOf: "2026-12-03" },
    { holdingsImported: false },
    { currency: "USD" },
    { holdings: [] },
    { holdings: [x, x] },
    { holdings: [{ ...x, currency: "USD" }] },
    { holdings: [{ ...x, name: "另一证券" }] },
    ...[null, "0", "-2", "NaN", "1e1000"].map((quantity) => ({
      holdings: [{ ...x, quantity }],
    })),
  ]) {
    const result = check(a, { ...b, accounts: [{ ...source, ...changes }] });
    assert.equal(result.check.status, "evidence");
    assert.deepEqual(result.changes, []);
    assert.deepEqual(result.crossings, []);
  }
  assert.equal(check(a, { ...b, source: "csv" }).check.status, "source");
  assert.equal(
    check(a, { ...b, accounts: [{ ...source, externalId: "manual_id:other" }] })
      .check.status,
    "directory"
  );
  assert.equal(
    check(a, { ...b, accounts: [source, source] }).check.status,
    "directory"
  );
});
test("explicit intraday timestamps compare in Shanghai time while a date alone cannot establish intraday order", () => {
  const old = structuredClone(a);
  const now = structuredClone(b);
  book(old).sourceAsOf = "2026-12-01T03:00:00Z";
  book(now).sourceAsOf = "2026/12/01 11:00:00";
  assert.equal(check(old, now).check.status, "evidence");
  book(now).sourceAsOf = "2026/12/01 11:01:00";
  assert.equal(check(old, now).changes.length, 1);
  assert.equal(check(a, now).changes.length, 0);
});
test("alerts count all differences but bound the saved examples", () => {
  const make = (n: number) =>
    Array.from({ length: 15 }, (_, i) => lot(String(i + 1), String(n), "10"));
  const result = check(snapshot("01", make(1)), snapshot("02", make(2)));
  assert.equal(result.changes.length, 8);
  assert.equal(result.check.changes, 15);
});
test("explicit holding alerts stay local and ordinary comparisons keep their existing route", () => {
  for (const text of [
    "开启持仓变化提醒",
    "仓位变化通知",
    "我的持仓变化时提醒我",
    "持仓有变化就告诉我",
    "帮我监测持仓变动",
    "Notify me when my holdings change",
    "position alerts",
  ]) {
    assert.ok(isHoldingWatchRequest(text), text);
    assert.ok(isPeriodicRequest(text), text);
  }
  for (const text of [
    "持仓变化",
    "最近三个月我的仓位发生了什么变化",
    "告诉我最近三个月的持仓变化",
    "根据持仓变化告诉我最近买了什么",
    "跟踪持仓公司的财报",
    "持仓上限",
    "交易风格",
  ]) {
    assert.equal(isPeriodicRequest(text), false, text);
  }
});
test("weights combine the same stock across aligned accounts but keep funds and currencies distinct", () => {
  const mixed = (day: string, value: string) => {
    const data = snapshot(day, [lot("X", "3", "25"), lot("Y", "2", "25")]);
    data.accounts.push(
      book(snapshot(day, [lot("X", "3", value)], "manual_id:second")),
      book(snapshot(day, [lot("X", "3", "25")], "fund:third")),
      book(snapshot(day, [lot("X", "3", "5000", "USD")], "manual_id:fourth"))
    );
    return data;
  };
  const prior = mixed("01", "25");
  const later = mixed("02", "50");
  const result = check(prior, later);
  assert.equal(result.check.compared, 4);
  assert.equal(result.check.changes, 0);
  assert.deepEqual(result.crossings, [
    {
      fund: false,
      symbol: "X",
      name: "样本X",
      currency: "CNY",
      before: "50",
      after: "60",
      limit: "50",
    },
  ]);
  const extra = later.accounts.find((x) => x.externalId === "manual_id:second");
  assert.ok(extra);
  extra.sourceAsOf = "2026-12-02T01:00:00Z";
  assert.equal(check(prior, later).check.limit, "unavailable");
  extra.sourceAsOf = "2026-12-02";
  extra.holdings = [lot("X", "3", null)];
  assert.equal(check(prior, later).check.limit, "unavailable");
  extra.holdings = [{ ...lot("X", "3", "50"), name: "不同证券" }];
  const old = prior.accounts.find((x) => x.externalId === extra.externalId);
  assert.ok(old);
  old.holdings = [{ ...lot("X", "3", "25"), name: "不同证券" }];
  assert.equal(check(prior, later).check.limit, "unavailable");
});
