import assert from "node:assert/strict";
import test from "node:test";
import type {
  LedgerAccount,
  LedgerAccountList,
  LedgerHolding,
} from "@milo/contracts";
import { Decimal } from "decimal.js";
import { checkHoldingLimit, holdingLimitPercent } from "./memory-limits.js";

function row(
  symbol: string,
  marketValue: string | null,
  currency: string | null = "CNY"
): LedgerHolding {
  return { symbol, name: null, quantity: "1", marketValue, currency };
}

function account(
  externalId: string,
  ...holdings: LedgerHolding[]
): LedgerAccount {
  return {
    externalId,
    holdings,
    holdingsImported: true,
    currency: "USD",
    name: "私人户名",
    totalAsset: "879321.56",
    sourceAsOf: null,
  };
}

function snapshot(...accounts: LedgerAccount[]): LedgerAccountList {
  return { source: "ths", importedAt: "2026-12-27T01:00:00.000Z", accounts };
}

const criterion = "单只持仓占比不超过 20%";

test("a single explicit holding cap is normalized without guessing the intended percentage", () => {
  for (const [input, limit] of [
    [criterion, "20"],
    ["单项持仓占比上限 15%", "15"],
    ["单只持仓上限20%", "20"],
    [" 单项持仓不超过 0.01 %。 ", "0.01"],
    ["单项持仓上限　１００．００％", "100"],
    ["单项持仓占比上限 05%", null],
    ["单只持仓上限 20.90%", "20.9"],
  ] as const) {
    assert.equal(holdingLimitPercent(input), limit, input);
  }
});

test("negations, conditions, mixed rules, other denominators and malformed values remain manual", () => {
  for (const input of [
    "",
    "不再执行单只持仓上限20%",
    "单只持仓占比不超过20%吗",
    "单只持仓占比不得低于20%",
    "单只持仓上限20%（科技股除外）",
    "若有盈利，单只持仓上限20%",
    "单只持仓上限20%，现金不少于10%",
    "单项持仓上限20%\n单项持仓上限30%",
    "单项持仓占比\n不超过20%",
    "单只持仓占总资产不超过20%",
    "单个账户单只持仓上限20%",
    "单只股票持仓占比上限20%",
    "单行业持仓占比不超过20%",
    "前三大持仓不超过20%",
    "单项持仓上限20",
    "单只持仓上限-1%",
    "单只持仓上限0.00%",
    "单只持仓上限100.01%",
    "单只持仓上限0.001%",
    "单只持仓上限1e1%",
    "单只持仓上限②%",
    "单只持仓上限2 0%",
  ]) {
    assert.equal(holdingLimitPercent(input), null, input);
    assert.equal(checkHoldingLimit(snapshot(), input), null, input);
  }
});

test("all accounts contribute in quote currency with fund and stock tickers kept distinct and cash excluded", () => {
  const data = snapshot(
    account(
      "fund_key:first",
      row("US", "200", "USD"),
      row("a", "10"),
      row("B", "25")
    ),
    account(
      "manual_id:second",
      { ...row(" A ", "20", " cny "), name: "甲" },
      row("C", "25"),
      row("CA", "200", "USD")
    ),
    account("fund:third", row("A", "20"))
  );
  const before = structuredClone(data);
  assert.deepEqual(checkHoldingLimit(data, "单项持仓上限30%"), {
    limit: "30",
    groups: [
      {
        currency: "CNY",
        status: "within",
        total: 4,
        over: 0,
        largest: { name: "甲", symbol: "A", weightPercent: "30" },
      },
      {
        currency: "USD",
        status: "over",
        total: 2,
        over: 2,
        largest: { name: null, symbol: "CA", weightPercent: "50" },
      },
    ],
  });
  assert.equal(checkHoldingLimit(data, criterion)?.groups[0]?.over, 3);
  assert.deepEqual(data, before);
});

test("exact lot values determine both the count and displayed side of the limit near a rounded tie", () => {
  const check = (value: string) =>
    checkHoldingLimit(
      snapshot(
        account(
          "fund_key:one",
          row("A", "1"),
          row("B", "0.8"),
          row("C", "0.2")
        ),
        account("fund_key:two", row("B", value))
      ),
      "单项持仓上限50%"
    )?.groups[0];
  const below = check("0.000000000000000001");
  assert.equal(below?.status, "within");
  assert.ok(new Decimal(below?.largest?.weightPercent ?? "NaN").lt(50));
  const tiny = check("1e-100");
  assert.equal(tiny?.status, "within");
  assert.ok(new Decimal(tiny?.largest?.weightPercent ?? "NaN").lt(50));
  const equal = check("0");
  assert.equal(equal?.status, "within");
  assert.equal(equal?.largest?.weightPercent, "50");
  const extra = checkHoldingLimit(
    snapshot(
      account("fund_key:one", row("A", "1"), row("B", "1")),
      account("fund_key:two", row("B", "1e-100"))
    ),
    "单项持仓上限50%"
  )?.groups[0];
  assert.equal(extra?.status, "over");
  assert.equal(extra?.over, 1);
  assert.equal(extra?.largest?.symbol, "B");
  assert.ok(new Decimal(extra?.largest?.weightPercent ?? "NaN").gt(50));
});

test("unknown currencies, duplicate positions and catalog-only accounts cannot prove compliance", () => {
  const first = account("fund_key:one", row("A", "1"));
  for (const other of [
    { ...account("manual_id:two"), holdingsImported: false },
    account("manual_id:two", row("B", "100"), row(" b ", "200")),
    account("manual_id:two", row("U", "100", null), row("U", "200", "US$")),
    account("manual_id:two", row(" ", "10")),
  ]) {
    const result = checkHoldingLimit(snapshot(first, other), criterion);
    assert.equal(result?.groups[0]?.currency, "CNY");
    for (const group of result?.groups ?? []) {
      assert.equal(group.status, "unknown");
      assert.equal(group.over, 0);
      assert.equal(group.largest, null);
    }
  }
  const unknown = account(
    "manual_id:two",
    row("U", "100", null),
    row("U", "200", "US$")
  );
  assert.deepEqual(checkHoldingLimit(snapshot(unknown), criterion)?.groups, [
    {
      currency: "unknown",
      status: "unknown",
      total: 2,
      over: 0,
      largest: null,
    },
  ]);
});

test("missing or contradictory values only suppress groups whose denominators cannot be computed", () => {
  for (const item of [
    row("A", null),
    row("A", "-1"),
    row("A", "NaN"),
    row("A", "0"),
    { ...row("A", "10"), quantity: "0" },
    { ...row("A", "10"), quantity: "-1" },
  ]) {
    const data = snapshot(
      account("fund_key:one", item, row("US", "100", "USD"))
    );
    const result = checkHoldingLimit(data, criterion);
    assert.deepEqual(result?.groups[0], {
      currency: "CNY",
      status: "unknown",
      total: 1,
      over: 0,
      largest: null,
    });
    assert.equal(result?.groups.at(1)?.status, "over");
  }
});

test("invalid sources and empty snapshots have no groups, and private labels stay redacted", () => {
  const data = snapshot(
    account("fund_key:privatebook", {
      ...row("PRIVATEBOOK", "12"),
      name: "私人户名",
    })
  );
  for (const empty of [
    { ...data, importedAt: null },
    { ...data, source: "csv" as const },
    { accounts: data.accounts, importedAt: data.importedAt },
    snapshot(),
    snapshot(account("fund_key:empty")),
    snapshot(account("fund_key:closed", { ...row("A", "0"), quantity: "0" })),
  ]) {
    assert.deepEqual(checkHoldingLimit(empty, criterion), {
      limit: "20",
      groups: [],
    });
  }
  assert.deepEqual(checkHoldingLimit(data, criterion)?.groups[0]?.largest, {
    name: null,
    symbol: "已隐藏",
    weightPercent: "100",
  });
});
