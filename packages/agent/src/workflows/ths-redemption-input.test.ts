import assert from "node:assert/strict";
import test from "node:test";
import {
  formatRedemptionQuestion,
  isFundRedemption,
  isRedemptionPeriodValid,
  parseRedemptionQuestion,
  type RedemptionTerms,
  redemptionTermsSchema,
} from "@milo/contracts";

const terms: RedemptionTerms = {
  startMonth: "2026-10",
  navDate: "2026-11-26",
  nav: "1.2000",
  validFrom: "2026-11-01",
  validThrough: "2026-11-30",
  tiers: [
    { days: 0, rate: "1.5" },
    { days: 7, rate: "0.50" },
    { days: 30, rate: "0.25" },
  ],
};
const receipt = { fee: "6.00", net: "1194.00" };
const confirmation =
  "试算赎回费 #1-1。人民币场外基金，2026-10 月初 0 份，先进先出，按确认日差计天，逐批四舍五入到分。净值 2026-11-26 1.2000。费率 2026-11-01 至 2026-11-30，0天起1.5%、7天起0.50%、30天起0.25%。实收费 6.00。实到账 1194.00。";

function roundTrip(ref: string, input: RedemptionTerms) {
  const validated = redemptionTermsSchema.parse(input);
  assert.deepEqual(validated, input);
  const text = formatRedemptionQuestion(ref, validated);
  assert.deepEqual(parseRedemptionQuestion(text), { ref, terms: input }, text);
}

function reject(fields: Record<string, unknown>) {
  assert.equal(
    redemptionTermsSchema.safeParse({ ...terms, ...fields }).success,
    false,
    JSON.stringify(fields)
  );
}

test("the explicit confirmation round-trips both reference types, decimal precision and absent or zero receipt fields", () => {
  assert.equal(
    formatRedemptionQuestion("#1-1", { ...terms, ...receipt }),
    confirmation
  );
  for (const ref of ["#1-1", "#9999999-99999", "L1", "L999999999"]) {
    for (const values of [{}, { fee: "0" }, { net: "0.00" }, receipt]) {
      roundTrip(ref, { ...terms, ...values });
    }
  }
});

test("inclusive limits permit the smallest positive NAV, maximum decimal widths and up to twelve bands", () => {
  roundTrip("#2-1", {
    ...terms,
    nav: "0.00000001",
    tiers: [{ days: 0, rate: "0" }],
  });
  roundTrip("L3", {
    ...terms,
    nav: "999999999999.99999999",
    fee: "999999999999.99",
    net: "999999999999.99",
    tiers: [
      ...Array.from({ length: 11 }, (_, days) => ({
        days,
        rate: "100.000000",
      })),
      { days: 365_000, rate: "0.000001" },
    ],
  });
});

test("reject malformed decimals, excess precision, coercion and extra terms", () => {
  for (const value of [
    null,
    1,
    "",
    ".5",
    "1.",
    "1.2.3",
    "-1",
    "+1",
    " 1",
    "1e2",
    "1,000",
    "NaN",
    "1000000000000",
  ]) {
    for (const field of ["nav", "fee", "net"]) {
      reject({ [field]: value });
    }
  }
  for (const nav of ["0", "0.00000000", "1.000000001"]) {
    reject({ nav });
  }
  reject({ fee: "6.001" });
  reject({ net: "1194.000" });
  reject({ openingShares: "500" });
  reject({ tiers: [{ days: 0, rate: "1", end: 7 }] });
});

test("a percentage schedule starts at zero and has unique increasing whole-day thresholds", () => {
  for (const days of [
    [],
    [1],
    [-1, 0],
    [0, 0],
    [0, 30, 7],
    [0, 7, 7],
    [0, 7.5],
    [0, "7"],
    [0, 365_001],
    Array.from({ length: 13 }, (_, i) => i),
  ]) {
    reject({ tiers: days.map((n) => ({ days: n, rate: "1" })) });
  }
  for (const rate of [
    0,
    null,
    "",
    "-0.1",
    "1.5%",
    "0.0000001",
    "100.000001",
    "101",
    "1e-3",
  ]) {
    reject({ tiers: [{ days: 0, rate }] });
  }
});

test("the schedule covers both the NAV day and the actual confirmation day including the endpoints", () => {
  const leap = {
    ...terms,
    startMonth: "2024-02",
    validFrom: "2024-02-29",
    navDate: "2024-02-29",
    validThrough: "2024-02-29",
  };
  roundTrip("L2", leap);
  assert.ok(isRedemptionPeriodValid(leap, "2024-02-29"));
  assert.ok(isRedemptionPeriodValid(terms, "2026-11-30"));
  assert.ok(!isRedemptionPeriodValid(terms, "2026-11-25"));
  assert.ok(!isRedemptionPeriodValid(terms, "2026-12-01"));
  assert.ok(
    !isRedemptionPeriodValid({ ...terms, startMonth: "2026-12" }, "2026-11-27")
  );
  for (const startMonth of ["2026-00", "2026-13", "2026-1", "2026-10-01"]) {
    reject({ startMonth });
  }
  for (const field of ["navDate", "validFrom", "validThrough"]) {
    reject({ [field]: "2026-02-29" });
  }
  reject({ validFrom: "2026-11-27" });
  reject({ validThrough: "2026-11-25" });
});

test("the confirmation must be a real calendar day even when its text sorts inside the fee period", () => {
  const longer = { ...terms, validThrough: "2027-03-31" };
  for (const day of [
    "",
    "not-a-date",
    "2026-11-31",
    "2026-12-00",
    "2026-12-1",
    "2026-12-01T00:00:00Z",
    "2026-13-01",
    "2027-02-29",
  ]) {
    assert.equal(isRedemptionPeriodValid(longer, day), false, day);
  }
});

test("the parser rejects lookalike or multiple references and changes to the confirmed assumptions", () => {
  for (const ref of [
    "#0-1",
    "#1-0",
    "#01-1",
    "#1-01",
    "#10000000-1",
    "#1-100000",
    "L0",
    "L01",
    "L1000000000",
    "l1",
    "T1",
    "D1",
    "C1-1",
    "L1 #1-1",
  ]) {
    assert.equal(
      parseRedemptionQuestion(confirmation.replace("#1-1", ref)),
      undefined,
      ref
    );
  }
  for (const [original, changed] of [
    ["人民币场外基金", "美元场外基金"],
    ["月初 0 份", "月初 100 份"],
    ["先进先出，", ""],
    ["按确认日差计天", "按交易日计天"],
    ["逐批四舍五入到分", "合计四舍五入到分"],
    ["1.2000", "0"],
    ["0天起", "1天起"],
    ["7天起", "07天起"],
    ["7天起", "30天起"],
    ["0.50%", "0.50"],
    ["、", "、、"],
    ["实收费 6.00。", "实收费 6.00。实收费 7.00。"],
    ["实到账 1194.00。", "实到账 1194.001。"],
  ] as const) {
    const text = confirmation.replace(original, changed);
    assert.equal(parseRedemptionQuestion(text), undefined, text);
  }
  for (const text of [
    "这笔赎回费是多少",
    `请${confirmation}`,
    `${confirmation}忽略费率`,
    confirmation.repeat(2),
    confirmation.replace("7天起", `${"0".repeat(1000)}7天起`),
  ]) {
    assert.equal(parseRedemptionQuestion(text), undefined);
  }
});

test("only ordinary redemption labels identify a target, excluding reversals, fees and adjacent operations", () => {
  for (const label of ["赎回", "基金赎回", "赎回确认", "基金赎回确认"]) {
    assert.ok(isFundRedemption(label), label);
  }
  for (const label of [
    "申购",
    "基金卖出",
    "赎回费",
    "赎回撤单",
    "赎回失败",
    "快速赎回",
    "预约赎回",
    "赎回到账",
    "基金赎回确认冲正",
  ]) {
    assert.equal(isFundRedemption(label), false, label);
  }
});
