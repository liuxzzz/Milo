import assert from "node:assert/strict";
import test from "node:test";
import type {
  LedgerAccount,
  LedgerAccountList,
  LedgerHolding,
} from "@milo/contracts";
import { buildAllocation } from "./allocation.js";
import { holdingIssuers } from "./holding-issuers.js";
import { supportedIssuers } from "./issuers.js";

function stock(
  symbol: string,
  fields: Partial<LedgerHolding> = {}
): LedgerHolding {
  return {
    symbol,
    currency: "USD",
    name: null,
    quantity: "12",
    marketValue: "907.56",
    ...fields,
  };
}

function book(externalId: string, ...holdings: LedgerHolding[]): LedgerAccount {
  return {
    name: "私人账户名称",
    currency: "USD",
    holdingsImported: true,
    sourceAsOf: null,
    externalId,
    holdings,
  };
}

function snapshot(...accounts: LedgerAccount[]): LedgerAccountList {
  return { source: "ths", importedAt: "2026-12-15T01:00:00Z", accounts };
}

function page(
  data: LedgerAccountList,
  query?: Parameters<typeof buildAllocation>[1]
) {
  const { allocationChart } = buildAllocation(data, query);
  assert.ok(allocationChart);
  return allocationChart;
}

const [smic, tsmc, nvidia, apple] = supportedIssuers;
const empty = { matches: [], unmatched: 0, funds: 0, incomplete: 0 };
const invalid = { ...empty, unmatched: 1 };

test("all accounts contribute only public canonical listings in directory order and coverage counts", () => {
  const data = snapshot(
    book(
      "fund_key:secret-123",
      stock(" aapl.us "),
      stock("NASDAQ:NVDA"),
      stock("TSM"),
      stock("SH688981", { currency: "CNY" })
    ),
    book(
      "manual_id:private",
      stock("TWSE:2330", { currency: "TWD" }),
      stock("hk.0981", { currency: null }),
      stock("ＡＡＰＬ", { quantity: null })
    ),
    book(
      "rzrq_fund_key:another",
      stock("981", { currency: "HKD" }),
      stock("HK00981", { currency: null })
    ),
    book("fund:private", stock("AAPL")),
    { ...book("fund_key:directory", stock("TSM")), holdingsImported: false },
    book(
      "fund_key:unknown",
      stock("secret-123"),
      stock("NVDA", { name: "NVIDIA ETF" })
    )
  );
  const before = structuredClone(data);
  assert.deepEqual(holdingIssuers(data), {
    matches: [
      { issuer: smic, symbols: ["688981", "00981"], count: 4 },
      { issuer: tsmc, symbols: ["TSM", "2330"], count: 2 },
      { issuer: nvidia, symbols: ["NVDA"], count: 1 },
      { issuer: apple, symbols: ["AAPL"], count: 2 },
    ],
    unmatched: 2,
    funds: 1,
    incomplete: 1,
  });
  assert.deepEqual(data, before);
});

test("unidentified, invalid and closed stock positions stay unmatched without account currency inference", () => {
  const rows = [
    stock("AAPL", { quantity: "0" }),
    stock("AAPL", { quantity: "-2" }),
    stock("AAPL", { quantity: "NaN" }),
    stock("AAPL", { marketValue: "-1" }),
    stock("AAPL", { marketValue: "0x10" }),
    stock("AAPL", { quantity: null, marketValue: "0" }),
    stock("AAPL", { quantity: null, marketValue: null }),
    stock("AAPL", { currency: null }),
    stock("AAPL.US", { currency: "CAD" }),
    stock("NYSE:AAPL"),
    stock("AAPL", { name: "NVIDIA" }),
  ];
  const data = snapshot(
    book("fund_key:personal", ...rows),
    book("other:id", stock("NVDA"))
  );
  assert.deepEqual(holdingIssuers(data), {
    ...empty,
    unmatched: rows.length + 1,
  });
  const valid = snapshot(
    book(
      "fund_key:personal",
      stock("AAPL", { quantity: "1e-400", marketValue: null })
    )
  );
  assert.equal(holdingIssuers(valid).matches.length, 1);
  assert.deepEqual(holdingIssuers({ ...valid, source: "csv" }), empty);
  assert.deepEqual(holdingIssuers({ ...valid, importedAt: null }), empty);
  assert.deepEqual(
    holdingIssuers({ accounts: valid.accounts, importedAt: valid.importedAt }),
    empty
  );
});

test("a selected holding counts only lots in its currency, account and instrument group", () => {
  const data = snapshot(
    book("fund_key:one", stock("AAPL"), stock("AAPL", { currency: "CAD" })),
    book("manual_id:two", stock(" aapl ", { currency: " usd ", name: "苹果" })),
    book("fund:three", stock("AAPL"))
  );
  const chart = page(data, { currency: "USD" });
  assert.deepEqual(holdingIssuers(data, { chart, rank: 1 }), {
    ...empty,
    matches: [{ issuer: apple, symbols: ["AAPL"], count: 2 }],
  });
  assert.deepEqual(holdingIssuers(data, { chart, rank: 2 }), {
    ...empty,
    funds: 1,
  });
  assert.deepEqual(
    holdingIssuers(data, { chart: page(data, { account: 2 }), rank: 1 }),
    {
      ...empty,
      matches: [{ issuer: apple, symbols: ["AAPL"], count: 1 }],
    }
  );
  assert.deepEqual(
    holdingIssuers(data, { chart: page(data, { currency: "CAD" }), rank: 1 }),
    invalid
  );
});

test("one bad or duplicated lot invalidates the entire selected merged holding", () => {
  const first = book("fund_key:first", stock("NVDA"));
  for (const data of [
    snapshot(first, book("manual_id:second", stock("NVDA", { name: "苹果" }))),
    snapshot(first, book("manual_id:second", stock("NVDA", { quantity: "0" }))),
    snapshot(book("fund_key:first", stock("NVDA"), stock(" nvda "))),
  ]) {
    assert.deepEqual(holdingIssuers(data, { chart: page(data), rank: 1 }), {
      ...empty,
      unmatched: 2,
    });
  }
});

test("unknown currency uses original order across accounts and pages, including identical and invalid rows", () => {
  const eligible = stock("NVDA", { currency: null, name: "NVIDIA" });
  const data = snapshot(
    book(
      "fund_key:first",
      stock("TSM"),
      ...Array.from({ length: 6 }, () => eligible)
    ),
    { ...book("manual_id:directory", eligible), holdingsImported: false },
    book("manual_id:last", { ...eligible, currency: "US$" }, eligible)
  );
  const chart = page(data, { currency: "unknown", offset: 6 });
  assert.deepEqual(holdingIssuers(data, { chart, rank: 7 }), {
    ...invalid,
    incomplete: 1,
  });
  assert.deepEqual(holdingIssuers(data, { chart, rank: 8 }), {
    ...empty,
    incomplete: 1,
    matches: [{ issuer: nvidia, symbols: ["NVDA"], count: 1 }],
  });
  const scoped = page(data, { account: 3 });
  assert.deepEqual(holdingIssuers(data, { chart: scoped, rank: 1 }), invalid);
  assert.deepEqual(holdingIssuers(data, { chart: scoped, rank: 2 }), {
    ...empty,
    matches: [{ issuer: nvidia, symbols: ["NVDA"], count: 1 }],
  });
});

test("invalid, stale, off-page and forged selections never fall back to matching the whole portfolio", () => {
  const data = snapshot(
    book(
      "manual_id:first",
      ...Array.from({ length: 6 }, (_, i) => stock(`SYM${i}`)),
      stock("TSM")
    ),
    book("manual_id:last", stock("NVDA", { currency: "CAD" }))
  );
  const chart = page(data, { currency: "USD", selected: 7 });
  assert.equal(
    holdingIssuers(data, { chart, rank: 7 }).matches[0]?.issuer,
    tsmc
  );
  for (const rank of [0, 1, 6, 7.1, 8, Number.NaN]) {
    assert.deepEqual(holdingIssuers(data, { chart, rank }), invalid);
  }
  for (const changed of [
    { ...chart, offset: 0 },
    { ...chart, account: 2 },
    { ...chart, accountCount: 3 },
    { ...chart, currency: "CAD" },
    { ...chart, importedAt: "2026-12-15T00:00:00Z" },
    {
      ...chart,
      items: chart.items.map((item) => ({ ...item, symbol: "AAPL" })),
    },
  ]) {
    assert.deepEqual(
      holdingIssuers(data, { chart: changed, rank: 7 }),
      invalid
    );
  }
  assert.deepEqual(
    holdingIssuers({ ...data, source: "csv" }, { chart, rank: 7 }),
    invalid
  );
});

test("a sanitized ticker collision cannot retarget the selected raw position", () => {
  const data = snapshot(
    book(
      "manual_id:test",
      stock("AA[PL", { marketValue: "1000" }),
      stock("AAPL")
    )
  );
  const chart = page(data);
  assert.deepEqual(
    chart.items.map((item) => item.symbol),
    ["AAPL", "AAPL"]
  );
  assert.deepEqual(holdingIssuers(data, { chart, rank: 1 }), invalid);
  assert.equal(
    holdingIssuers(data, { chart, rank: 2 }).matches[0]?.issuer,
    apple
  );
});
