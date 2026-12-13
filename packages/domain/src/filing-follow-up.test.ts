import assert from "node:assert/strict";
import test from "node:test";
import {
  groundFilingFollowUp,
  resolveFollowUpMetric,
} from "./filing-follow-up.js";

const margin =
  "毛利率（2Q26）为 25.3%，上季（1Q26）为 20.1%，环比增加 5.2 个百分点。来源：公告第 1 页，季度业绩摘要。";
const yoyMargin =
  "毛利率（2Q26）为 25.3%，去年同期（2Q25）为 20.4%，同比增加 4.9 个百分点。来源：公告第 1 页，季度业绩摘要。";
const utilization =
  "产能利用率（2Q26）为 93.7%，上季（1Q26）为 93.1%，环比增加 0.6 个百分点。来源：公告第 5 页，Shipment and Utilization。";
const cause =
  "公司把本季毛利率环比上升归因于产能利用率提高和产品组合变化。来源：公告第 4 页，季度经营业绩摘要。";
const inventory =
  "存货（2025-09-30）为 10,250 USD。与披露中的 2024-12-31（12,000 USD）相比，减少 1,750 USD。XBRL：us-gaap.InventoryNet。";
const opCash =
  "同比：经营活动现金流量净额（2025-07-01 至 2025-09-30）为 -12,250 USD。与披露中的 2024-07-01 至 2024-09-30（20,000 USD）相比，减少 32,250 USD。XBRL：us-gaap.NetCashProvidedByUsedInOperatingActivities。";

test("a neutral metric reference uses only a saved numeric observation and its verified basis", () => {
  const original = "这个指标有没有提高？";
  const answer = groundFilingFollowUp(original, {
    summary: `首次核对。\n${margin}\n${cause}`,
  });
  assert.ok(answer.kind === "resolved");
  assert.equal(answer.question, original);
  assert.equal(answer.resolvedQuestion, "毛利率有没有提高（环比）？");
  assert.deepEqual(answer.candidate, {
    metric: "grossMargin",
    label: "毛利率",
    periods: ["2Q26"],
    bases: ["quarter"],
  });
  for (const question of [
    "这项指标同比如何？",
    "该指标比上次提高了吗？",
    "全年这个指标呢？",
    "Was that indicator above target?",
    "How did this measure change year over year?",
  ]) {
    const x = groundFilingFollowUp(question, { summary: margin });
    assert.ok(
      x.kind === "resolved" &&
        !x.resolvedQuestion.includes("环比") &&
        !x.resolvedQuestion.includes("quarter over quarter"),
      question
    );
  }
  for (const [question, expected] of [
    ["这个指标下季还在改善吗？", "毛利率下季还在改善吗（同比）？"],
    ["这项指标下一季度还在改善吗？", "毛利率下一季度还在改善吗（同比）？"],
    [
      "Is this metric still improving next quarter?",
      "Is gross margin still improving next quarter (year over year)?",
    ],
    ["这个指标比上季有改善吗？", "毛利率比上季有改善吗？"],
    [
      "Did this metric improve compared with last quarter?",
      "Did gross margin improve compared with last quarter?",
    ],
    [
      "Can you forecast this metric for next quarter?",
      "Can you forecast gross margin for next quarter?",
    ],
  ] as const) {
    const result = groundFilingFollowUp(question, { summary: yoyMargin });
    assert.ok(result.kind === "resolved");
    assert.equal(result.resolvedQuestion, expected);
  }
  const next = groundFilingFollowUp("How did this metric change?", {
    summary: margin,
  });
  assert.ok(next.kind === "resolved");
  assert.equal(
    next.resolvedQuestion,
    "How did gross margin change (quarter over quarter)?"
  );
});

test("a report and its own follow-up contribute distinct candidates; an explicit choice preserves the owner's question", () => {
  const x = groundFilingFollowUp("这个指标改善了吗？", {
    summary: margin,
    followUpSummary: utilization,
  });
  assert.ok(x.kind === "clarify");
  assert.deepEqual(
    x.candidates.map((c) => c.label),
    ["毛利率", "产能利用率"]
  );
  assert.ok(x.message.includes("毛利率") && x.message.includes("产能利用率"));
  const u = x.candidates.find((c) => c.metric === "utilization");
  assert.ok(u);
  assert.equal(
    resolveFollowUpMetric(x.question, u),
    "产能利用率改善了吗（环比）？"
  );
  const dual = groundFilingFollowUp("这个指标改善了吗？", {
    summary: margin,
    followUpSummary: yoyMargin,
  });
  assert.ok(dual.kind === "resolved");
  assert.deepEqual(dual.candidate.bases, ["quarter", "year"]);
  assert.equal(dual.resolvedQuestion, "毛利率改善了吗（环比和同比）？");
  const explicit = groundFilingFollowUp("这个指标同比改善了吗？", {
    summary: margin,
    followUpSummary: yoyMargin,
  });
  assert.ok(explicit.kind === "resolved");
  assert.equal(explicit.resolvedQuestion, "毛利率同比改善了吗？");
});

test("SEC legacy observations and a current amount without a matching comparator identify a metric only", () => {
  const x = groundFilingFollowUp("这个指标呢？", { summary: inventory });
  assert.ok(x.kind === "resolved");
  assert.deepEqual(x.candidate, {
    metric: "inventory",
    label: "存货",
    periods: ["2025-09-30"],
    bases: [],
  });
  assert.equal(x.resolvedQuestion, "存货呢？");
  const gap =
    "同比：现金及现金等价物（2025-09-30）为 0 USD。该申报缺少可核对的上年同期对照。XBRL：us-gaap.CashAndCashEquivalentsAtCarryingValue。";
  const p = groundFilingFollowUp("这个指标提高了吗？", { summary: gap });
  assert.ok(p.kind === "resolved" && p.candidate.metric === "cash");
  assert.deepEqual(p.candidate.bases, []);
  const cf = groundFilingFollowUp("Is that metric improving?", {
    summary: opCash,
  });
  assert.ok(
    cf.kind === "resolved" && cf.candidate.metric === "operatingCashFlow"
  );
  assert.equal(
    cf.resolvedQuestion,
    "Is operating cash flow improving (year over year)?"
  );
  assert.deepEqual(cf.candidate.periods, ["2025-07-01 至 2025-09-30"]);
  const rev = groundFilingFollowUp("the same metric?", {
    summary:
      "营收（2Q26）为 3,005.6 百万美元，上季（1Q26）为 2,505.5 百万美元，环比增加 500.1 百万美元。来源：公告第 1 页，季度业绩摘要。",
  });
  assert.ok(rev.kind === "resolved" && rev.candidate.metric === "revenue");
});

test("missing or indirect observations, other subjects and explicit replacement questions cannot silently supply the antecedent", () => {
  for (const evidence of [
    undefined,
    { summary: cause },
    {
      summary:
        "毛利率：本次公告未提取到本期（3Q26）与上季（2Q26）可核对的环比数值，请核对原文。",
    },
    {
      summary: `以下指标是本机模型选取的间接线索，尚不足以直接回答当前问题。\n${margin}`,
    },
    { summary: "存货（2025-09-30）为 10%。" },
  ]) {
    const x = groundFilingFollowUp("这个指标呢？", evidence);
    assert.ok(x.kind === "clarify" && !x.candidates.length);
  }
  for (const question of [
    "下期只看产能利用率",
    "Was revenue higher?",
    "为什么会这样？",
    "上述原因是什么？",
    "Does that cause a drop?",
    "Did it improve?",
  ]) {
    assert.deepEqual(groundFilingFollowUp(question, { summary: margin }), {
      kind: "unchanged",
      question,
    });
  }
  for (const question of [
    "这个指标和营收怎么变了？",
    "Does revenue affect this metric?",
    "这个指标与研发投入有什么关系？",
  ]) {
    const x = groundFilingFollowUp(question, { summary: margin });
    assert.ok(x.kind === "clarify" && x.candidates.length === 1, question);
  }
});

test("SMIC consolidated profit and operating cash flow can ground an individual metric, with explicit choices for mixed evidence", () => {
  const profit =
    "合并本期净利润（3Q26）为 650.925 百万美元，上季（2Q26）为 733.219 百万美元，环比减少 82.294 百万美元（11.22%）。来源：公告第 4 页，季度经营业绩表。";
  const cash =
    "经营活动现金流量净额（3Q26）为 1,182.208 百万美元，上季（2Q26）为 2,522.116 百万美元，环比减少 1,339.908 百万美元（53.13%）。来源：公告第 8 页，现金流量表。";
  const cn = groundFilingFollowUp("这个指标有改善吗？", { summary: profit });
  assert.ok(cn.kind === "resolved");
  assert.deepEqual(cn.candidate, {
    metric: "netProfit",
    label: "合并本期净利润",
    periods: ["3Q26"],
    bases: ["quarter"],
  });
  assert.equal(cn.resolvedQuestion, "合并本期净利润有改善吗（环比）？");
  const en = groundFilingFollowUp("Did this metric improve?", {
    summary: profit,
  });
  assert.ok(en.kind === "resolved");
  assert.equal(
    en.resolvedQuestion,
    "Did consolidated net profit improve (quarter over quarter)?"
  );
  const changedBasis = groundFilingFollowUp("这个指标同比有改善吗？", {
    summary: cash,
  });
  assert.ok(changedBasis.kind === "resolved");
  assert.deepEqual(changedBasis.candidate, {
    metric: "operatingCashFlow",
    label: "经营活动现金流量净额",
    periods: ["3Q26"],
    bases: ["quarter"],
  });
  assert.equal(
    changedBasis.resolvedQuestion,
    "经营活动现金流量净额同比有改善吗？"
  );
  const multiple = groundFilingFollowUp("这个指标呢？", {
    summary: profit,
    followUpSummary: cash,
  });
  assert.ok(multiple.kind === "clarify");
  assert.deepEqual(
    multiple.candidates.map((candidate) => candidate.metric),
    ["netProfit", "operatingCashFlow"]
  );
  for (const wrong of [
    profit.replace("合并本期净利润", "归母净利润"),
    profit.replace("650.925 百万美元", "650.925%"),
    "合并本期净利润：公告未提取到可核对金额。",
  ]) {
    const outcome = groundFilingFollowUp("这个指标呢？", { summary: wrong });
    assert.ok(outcome.kind === "clarify" && outcome.candidates.length === 0);
  }
});

test("an explicit watch adds evidence for the next question, including ambiguity with the main question", () => {
  const watch = { evidence: yoyMargin };
  const ask = "这个指标还在改善吗？";
  const result = groundFilingFollowUp(ask, {
    summary: "等待进一步信息",
    watch,
  });
  assert.ok(
    result.kind === "resolved" && result.resolvedQuestion.includes("毛利率")
  );
  assert.equal(
    groundFilingFollowUp(ask, { summary: utilization, watch }).kind,
    "clarify"
  );
});
