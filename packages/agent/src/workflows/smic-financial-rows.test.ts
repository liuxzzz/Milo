import assert from "node:assert/strict";
import test from "node:test";
import type { SmicReport } from "@milo/connectors/smic";
import { requestedSmicCashMetrics, unsupportedSmicMetrics } from "@milo/domain";
import {
  matchSmicMetrics,
  smicMovements,
  smicStatement,
} from "./smic-metrics.js";

// Numeric excerpts from pages 4 and 8 of the issuer's Q3 and Q2 releases.
// Thousands of USD in the source, millions of USD in the generated lines.
const q3Profit = "Profit for the period 650,925 733,219 -11.2% 315,466 106.3%";
const q3Results = [
  "- 4 - Summary of Third Quarter 2026 Operating Results Amounts in US$ thousands, except for earnings per share 3Q26 2Q26 QoQ 3Q25 YoY",
  "Revenue 3,190,038 3,005,588 6.1% 2,381,822 33.9% Cost of sales (2,236,848) (2,244,948) -0.4% (1,859,011) 20.3%",
  "Profit from operations 710,063 534,179 32.9% 351,069 102.3% Income tax expense (26,996) (76,867) -64.9% (21,610) 24.9%",
  q3Profit,
  "Profit for the period attributable to: Owners of the Company 428,405 479,197 -10.6% 191,758 123.4%",
  "Non-controlling interests 222,520 254,022 -12.4% 123,708 79.9%",
  q3Profit,
  "Gross margin 29.9% 25.3% 22.0% Earnings per share",
].join(" ");
const q3Cash = [
  "Capital Structure Amounts in US$ thousands 3Q26 2Q26 Cash and cash equivalents 8,303,843 8,216,015",
  "Cash Flow Amounts in US$ thousands 3Q26 2Q26 Net cash generated from operating activities 1,182,208 2,522,116",
  "Net cash used in investing activities (2,103,977) (2,271,242) Net cash generated from financing activities 910,189 607,106",
].join(" ");
const q3: SmicReport = {
  year: 2026,
  quarter: 3,
  filedOn: "2026-11-12",
  accession: "smic-2026q3-47def3df22eaaa2b",
  url: "https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf",
  pages: ["", "", "", q3Results, "", "", "", q3Cash],
};
const q2: SmicReport = {
  ...q3,
  quarter: 2,
  accession: "smic-2026q2-3063946fe4c171a4",
  filedOn: "2026-08-13",
  url: "https://smic.cdn.shwebspace.com/uploads/6a7d7c4f/ER_EN.pdf",
  pages: [
    "",
    "",
    "",
    "Summary of Second Quarter 2026 Operating Results Amounts in US$ thousands, except for earnings per share 2Q26 1Q26 QoQ 2Q25 YoY Profit for the period 733,219 230,912 217.5% 146,681 399.9% Gross margin 25.3% 20.1% 20.4% Earnings per share",
    "",
    "",
    "",
    "Cash Flow Amounts in US$ thousands 2Q26 1Q26 Net cash generated from operating activities 2,522,116 684,985 Net cash used in investing activities (2,271,242) (1,696,597)",
  ],
};
test("profits and operating cash come from the requested quarter, metric and labeled column", () => {
  assert.equal(
    smicStatement(q3, "netProfit"),
    "合并本期净利润（3Q26）为 650.925 百万美元，上季（2Q26）为 733.219 百万美元，环比减少 82.294 百万美元（11.22%）。来源：公告第 4 页，季度经营业绩表。"
  );
  assert.equal(
    smicStatement(q3, "operatingCashFlow"),
    "经营活动现金流量净额（3Q26）为 1,182.208 百万美元，上季（2Q26）为 2,522.116 百万美元，环比减少 1,339.908 百万美元（53.13%）。来源：公告第 8 页，现金流量表。"
  );
  assert.ok(
    smicStatement(q2, "netProfit", "同比").includes(
      "去年同期（2Q25）为 146.681 百万美元"
    )
  );
  assert.ok(
    smicStatement(q2, "operatingCashFlow").includes(
      "上季（1Q26）为 684.985 百万美元"
    )
  );
  assert.ok(
    smicStatement(q3, "operatingCashFlow", "同比").includes("未提取到")
  );
  assert.deepEqual(smicMovements(q3, "netProfit", "环比、同比"), [
    { basis: "quarter", direction: "down" },
    { basis: "year", direction: "up" },
  ]);
  assert.deepEqual(smicMovements(q3, "operatingCashFlow", "同比"), []);
});

test("current-quarter wording keeps separate named, historical and forecast periods", () => {
  for (const period of ["这一季", "最新一个季度", "最近的一个季度"]) {
    assert.ok(
      smicStatement(
        q3,
        "netProfit",
        `${period}合并净利润环比变了多少？`
      ).includes("11.22%"),
      period
    );
  }
  for (const period of [
    "第一季度",
    "2024一季度",
    "上一季",
    "过去四季",
    "预测下一季",
    "最新一季与第一季度",
    "这一季和2024一季度",
  ]) {
    assert.ok(
      smicStatement(
        q3,
        "netProfit",
        `${period}的合并净利润环比如何？`
      ).includes("当前依据不足以核对所问期间"),
      period
    );
  }
});

test("a reporting quarter and shared comparison apply to every named metric", () => {
  const tail = "中芯国际第二季度合并本期净利润和经营活动现金流量净额同比如何？";
  const front = "中芯国际第二季度同比，净利润和经营现金流如何？";
  for (const question of [tail, front]) {
    assert.deepEqual(smicMovements(q2, "netProfit", question), [
      { basis: "year", direction: "up" },
    ]);
    assert.ok(
      smicStatement(q2, "operatingCashFlow", question).includes(
        "去年同期（2Q25）"
      )
    );
    assert.deepEqual(smicMovements(q2, "operatingCashFlow", question), []);
  }
  const separate = "净利润同比、经营现金流环比变化如何？";
  const older = "2024年第二季度营收同比、净利润环比";
  assert.deepEqual(smicMovements(q3, "revenue", older), []);
  assert.deepEqual(smicMovements(q3, "netProfit", older), []);
  assert.deepEqual(smicMovements(q3, "netProfit", separate), [
    { basis: "year", direction: "up" },
  ]);
  assert.deepEqual(smicMovements(q3, "operatingCashFlow", separate), [
    { basis: "quarter", direction: "down" },
  ]);
  const both = "营收、净利润和经营现金流的环比和同比变化如何？";
  for (const metric of ["revenue", "netProfit", "operatingCashFlow"] as const) {
    const statement = smicStatement(q3, metric, both);
    assert.ok(statement.includes("环比") && statement.includes("同比"), metric);
  }
});

test("do not substitute different perimeters, time columns, currency units, or conflicting totals", () => {
  for (const page of [
    q3Results.replaceAll(
      q3Profit,
      "Adjusted profit for the period 9 8 12.5% 7 28.6%"
    ),
    q3Results.replace(q3Profit, q3Profit.replace("650,925", "650,000")),
    q3Results.replaceAll("650,925 733,219 -11.2%", "650,925 -11.2%"),
    q3Results.replaceAll("650,925", "6,50,925"),
    q3Results.replace("3Q26 2Q26 QoQ 3Q25", "3Q26 3Q25 QoQ 2Q26"),
    q3Results.replace("US$ thousands", "RMB millions"),
  ]) {
    assert.deepEqual(
      smicMovements({ ...q3, pages: ["", page] }, "netProfit", "环比"),
      []
    );
  }
  for (const page of [
    q3Cash.replace(
      "generated from operating activities",
      "used in investing activities"
    ),
    q3Cash.replace(
      "Cash Flow Amounts in US$ thousands 3Q26 2Q26",
      "Cash Flow Amounts in US$ thousands 3Q26 3Q25"
    ),
    q3Cash.replace("1,182,208 2,522,116", "1,182,208"),
    q3Cash.replace("1,182,208 2,522,116", "1,182,208 2,522,116 999"),
    q3Cash.replace(
      "Cash Flow Amounts in US$ thousands",
      "Cash Flow Amounts in HK$ thousands"
    ),
  ]) {
    assert.deepEqual(
      smicMovements({ ...q3, pages: [page] }, "operatingCashFlow", "环比"),
      []
    );
  }
});

test("parenthesized losses keep their sign and a nonpositive base cannot supply a growth percentage", () => {
  const losses = q3Results.replaceAll(
    q3Profit,
    "Profit for the period (10,250) (20,500) N/A 0 N/A"
  );
  const summary = smicStatement({ ...q3, pages: ["", losses] }, "netProfit");
  assert.ok(
    summary.includes(
      "为 -10.25 百万美元，上季（2Q26）为 -20.5 百万美元，环比增加 10.25 百万美元。"
    )
  );
  const cash = q3Cash.replace("1,182,208 2,522,116", "(1,500) 0");
  assert.ok(
    smicStatement({ ...q3, pages: [cash] }, "operatingCashFlow").includes(
      "为 -1.5 百万美元，上季（2Q26）为 0 百万美元，环比减少 1.5 百万美元。"
    )
  );
});

test("compound primary and follow-up questions select only explicitly requested company-wide numbers", () => {
  assert.deepEqual(matchSmicMetrics("营收增长是否转化为净利润和经营现金流？"), [
    "revenue",
    "netProfit",
    "operatingCashFlow",
  ]);
  assert.deepEqual(
    requestedSmicCashMetrics("consolidated net profit and operating cash flow"),
    ["netProfit", "operatingCashFlow"]
  );
  assert.deepEqual(requestedSmicCashMetrics("经营活动产生的现金净流量"), [
    "operatingCashFlow",
  ]);
  for (const [question, gap] of [
    ["归属于母公司股东的净利润", "归母净利润"],
    ["净利润（归母口径）", "归母净利润"],
    ["调整后净利润", "调整后净利润"],
    ["扣非净利润", "扣非净利润"],
    ["扣非归母净利润", "扣非净利润"],
    ["非控股股东应占净利润", "少数股东损益"],
    ["net profit attributable to non-controlling interests", "少数股东损益"],
    ["net profit per share", "每股收益"],
    ["净利润率", "净利率"],
    ["经营现金流入和流出", "经营现金流入或流出"],
    ["经营现金流和净利润的比值", "经营现金流与净利润比值"],
    ["cash flow to net income ratio", "经营现金流与净利润比值"],
    ["经营现金流/净利润", "经营现金流与净利润比值"],
    ["自由现金流", "自由现金流"],
    ["资本开支", "资本开支"],
    ["投资活动现金流", "投资活动现金流"],
    ["筹资活动现金流", "筹资活动现金流"],
    ["营业利润", "营业利润"],
  ] as const) {
    assert.deepEqual(requestedSmicCashMetrics(question), [], question);
    assert.deepEqual(unsupportedSmicMetrics(question), [gap], question);
  }
  assert.deepEqual(
    requestedSmicCashMetrics(
      "归母净利润、合并本期净利润、经营现金流入和经营现金流量净额"
    ),
    ["netProfit", "operatingCashFlow"]
  );
});
