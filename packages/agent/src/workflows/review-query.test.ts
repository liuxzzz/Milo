import assert from "node:assert/strict";
import test from "node:test";
import {
  accountInQuestion,
  isAccountFilter,
  mentions,
  positionInstrumentKey,
  securityIn,
} from "./review-query.js";

test("account filters preserve the account type and reject ambiguous indices", () => {
  assert.equal(isAccountFilter("只看第二个账户"), true);
  assert.equal(isAccountFilter("账户1的交易"), false);
  assert.deepEqual(accountInQuestion("股票账户2", 2, "本月"), {
    explicit: 2,
    input: "股票账户 ",
  });
  for (const text of ["账户0", "账户3", "账户1和账户2"]) {
    assert.equal(typeof accountInQuestion(text, 2, "本月"), "string");
  }
});

test("security lookup protects month and row references and respects ticker boundaries", () => {
  const rows = [
    { symbol: "2026", name: "甲公司" },
    { symbol: "88", name: "乙公司" },
  ];
  assert.equal(securityIn("2026-12 #1-88", [], rows).symbol, undefined);
  assert.equal(securityIn("2026-12 #1-88 甲公司", [], rows).symbol, "2026");
  assert.equal(securityIn("甲公司和乙公司", [], rows).ambiguous, true);
  assert.equal(mentions("查 AAPL 的持仓", "aapl"), true);
  assert.equal(mentions("查 AAPL 的持仓", "AAP"), false);
});

test("stock aliases match only within the same market and instrument", () => {
  const key = (market: string, type: string) =>
    positionInstrumentKey({ market, type });
  assert.equal(key("SH", "股票"), key("SH", "stock"));
  assert.notEqual(key("SH", "股票"), key("SZ", "stock"));
  assert.notEqual(key("SH", "股票"), key("SH", "ETF"));
});
