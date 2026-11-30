import assert from "node:assert/strict";
import test from "node:test";
import {
  issuerName,
  matchHoldingIssuer,
  matchQuestionIssuer,
  supportedIssuers,
} from "./issuers.js";

const stock = { externalId: "fund_key:example", currency: null };
const position = (
  symbol: string,
  currency: string | null = null,
  name: string | null = null
) => ({ symbol, currency, name });
const smic = {
  source: "smic",
  issuerId: "688981",
  name: "中芯国际（沪 688981 / 港 00981）",
};

test("Shanghai and Hong Kong listings select the same SMIC disclosure source", () => {
  for (const symbol of [
    "688981.SH",
    "SH688981",
    "SSE:688981",
    "00981.HK",
    "hk.0981",
    "HKEX:981",
  ]) {
    assert.deepEqual(matchHoldingIssuer(stock, position(symbol)), smic, symbol);
  }
  assert.deepEqual(matchHoldingIssuer(stock, position("688981", "CNY")), smic);
  assert.deepEqual(matchHoldingIssuer(stock, position("981", "HKD")), smic);
  assert.deepEqual(
    matchHoldingIssuer(stock, position("00981", null, "中芯國際")),
    smic
  );
});

test("verified US stock markets and Taiwanese shares use the form's existing SEC identifiers", () => {
  for (const [symbol, id] of [
    ["TSM.US", "0001046179"],
    ["NYSE:TSM", "0001046179"],
    ["2330.TW", "0001046179"],
    ["NASDAQ:NVDA", "0001045810"],
    ["AAPL.US", "0000320193"],
  ] as const) {
    assert.equal(
      matchHoldingIssuer(stock, position(symbol))?.issuerId,
      id,
      symbol
    );
  }
  assert.equal(
    matchHoldingIssuer(
      { externalId: "rzrq_fund_key:test", currency: null },
      position("nvda", "usd")
    )?.issuerId,
    "0001045810"
  );
  assert.equal(
    matchHoldingIssuer(
      { externalId: "manual_id:test" },
      position("2330", "TWD")
    )?.issuerId,
    "0001046179"
  );
  assert.equal(
    matchHoldingIssuer(stock, position("2330", null, "台積電"))?.issuerId,
    "0001046179"
  );
  assert.equal(
    matchHoldingIssuer(
      { ...stock, currency: "CNY" },
      position("AAPL", "USD", "Apple Inc.")
    )?.issuerId,
    "0000320193"
  );
});

test("ambiguous stock codes, unsupported markets and contradictory security metadata stay manual", () => {
  for (const holding of [
    position("2330"),
    position("2330.HK", "HKD"),
    position("02330", "HKD"),
    position("2330", "HKD"),
    position("AAPL", "CAD"),
    position("AAPL.NE", "CAD"),
    position("AAPL.US", "CAD"),
    position("NYSE:AAPL", "USD"),
    position("00981.SZ", "CNY"),
    position("688981.HK"),
    position("TWSE:TSM"),
    position("HK.000981", "HKD"),
    position("AAPL", "USD", "NVIDIA"),
    position("688981.SH", "CNY", "中芯国际主题ETF"),
    position("AAPL.US", "USD", "Apple Bull 2X"),
    position("NVDA", "USD", "Nvidia Labs"),
    position("12345", "HKD", "中芯国际"),
    position("", null, "苹果"),
  ]) {
    assert.equal(
      matchHoldingIssuer(stock, holding),
      null,
      `${holding.symbol} ${holding.name}`
    );
  }
  assert.equal(
    matchHoldingIssuer({ ...stock, currency: "USD" }, position("AAPL")),
    null
  );
  assert.equal(
    matchHoldingIssuer({ ...stock, currency: "TWD" }, position("2330")),
    null
  );
  assert.equal(
    matchHoldingIssuer({ ...stock, currency: "HKD" }, position("981")),
    null
  );
});

test("only imported stock accounts can supply a candidate and valuations never decide identity", () => {
  for (const externalId of [
    "fund:test",
    "fund_id:test",
    "cust_id:test",
    "unknown",
    "",
    "manual_id:",
  ]) {
    assert.equal(
      matchHoldingIssuer(
        { externalId, currency: "HKD" },
        position("00981.HK", "HKD", "中芯国际")
      ),
      null,
      externalId
    );
  }
  assert.equal(
    matchHoldingIssuer(
      { ...stock, holdingsImported: false },
      position("00981.HK")
    ),
    null
  );
  const valued = {
    ...position("2330"),
    quantity: "10000",
    marketValue: "250000000",
  };
  assert.equal(matchHoldingIssuer(stock, valued), null);
});

test("supported names and custom CIKs display consistently with the directory", () => {
  assert.equal(supportedIssuers.length, 4);
  for (const item of supportedIssuers) {
    assert.equal(issuerName(item), item.name);
  }
  assert.equal(
    issuerName({ source: "sec", issuerId: "0000000421" }),
    "CIK 0000000421"
  );
});

test("a single explicit company can prefill a mandate draft from the owner's words", () => {
  for (const [question, id] of [
    ["每周核对中芯国际的毛利率和产能利用率。", "688981"],
    ["SMIC的毛利率怎么样？", "688981"],
    ["中芯國際（HKEX:981）的季度业绩", "688981"],
    ["跟踪沪 688981 / 港 00981 的毛利率", "688981"],
    ["核对台積電、TSMC两种写法指的这家公司的财报", "0001046179"],
    ["How did TSMC's revenue change?", "0001046179"],
    ["看 2330.TW 的分红", "0001046179"],
    ["关注臺股2330的收入", "0001046179"],
    ["Nvidia Corporation 的营收", "0001045810"],
    ["NVDA 的营收", "0001045810"],
    ["对比中芯国际与上季度的毛利率", "688981"],
    ["跟踪 AAPL", "0000320193"],
    ["苹果公司的库存怎么样？", "0000320193"],
    ["Apple’s gross margin", "0000320193"],
    ["跟踪苹果的财报", "0000320193"],
    ["ＳＭＩＣ本期与上季相比如何？", "688981"],
  ]) {
    assert.equal(matchQuestionIssuer(question ?? "")?.issuerId, id, question);
  }
});

test("ambiguous names, overlapping words, bare numbers and competing companies leave issuer selection open", () => {
  for (const question of [
    "关注中芯",
    "Which semiconductor company grew revenue?",
    "苹果价格涨了吗？",
    "Check apple juice inventory",
    "毛利率为 2330 或 981",
    "688981",
    "TRACE COSMIC earnings",
    "Pineapple Inc profits",
    "tesmcorp",
    "brávNVDA",
    "aapl results",
    "X_AAPL",
    "AAPL.NE",
    "NYSE:AAPL",
    "2330.HK",
    "0981.SZ",
    "比较台积电和中芯国际的毛利率",
    "Compare Nvidia with Apple Inc.",
    "比较中芯国际和华虹的毛利率",
    "比较华虹与中芯国际的营收",
    "比较中芯国际的毛利率和华虹半导体的毛利率",
    "Compare SMIC’s revenue to Intel’s revenue",
    "苹果（NYSE:AAPL）的营收",
    "TSMC.foo earnings",
    "SMIC versus Intel results",
    "Intel vs. SMIC operating cash flow",
    "看中芯国际主题ETF",
    "NASDAQ:NVDA leveraged ETP",
  ]) {
    assert.equal(matchQuestionIssuer(question), null, question);
  }
});
