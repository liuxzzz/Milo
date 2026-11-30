import assert from "node:assert/strict";
import test from "node:test";
import type { SmicReport } from "@milo/connectors/smic";
import { smicExplanation } from "./smic-explanation.js";

const q3Quote =
  "Gross margin was 29.9% in 3Q26, compared to 25.3% in 2Q26, due to the increase in utilization rate and the product mix change in 3Q26.";
const q2Quote =
  "Gross margin was 25.3% in 2Q26, compared to 20.1% in 1Q26, due to the increase in average selling price and the product mix change in 2Q26.";
const q1Quote =
  "Gross margin was 20.1% in 1Q26, compared to 19.2% in 4Q25, due to the product mix change and the increase of average selling price in 1Q26.";
function fixture(quarter: 1 | 2 | 3, sentence: string): SmicReport {
  const name = ["First", "Second", "Third"][quarter - 1];
  return {
    year: 2026,
    quarter,
    filedOn: "2026-11-12",
    url: "https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf",
    accession: `smic-2026q${quarter}-47def3df22eaaa2b`,
    pages: [
      "",
      "Next-quarter guidance",
      "",
      `- 4 - Summary of ${name} Quarter 2026 Operating Results ▪ Revenue rose due to higher shipments. ▪ ${sentence} ▪ Operating expenses increased.`,
    ],
  };
}

test("quarter-specific management attribution distinguishes reported drivers from a hypothesis", () => {
  const hypothesis = "产能利用率上升是否带动毛利率改善？";
  const q3 = smicExplanation(fixture(3, q3Quote), hypothesis);
  assert.ok(q3.includes("产能利用率提高和产品组合变化"));
  assert.ok(
    q3.includes("未量化各因素的贡献") &&
      q3.includes("公告第 4 页") &&
      q3.includes(q3Quote)
  );
  const contrary = smicExplanation(fixture(3, q3Quote), "毛利率为什么下降？");
  assert.ok(
    contrary.includes("本季毛利率环比上升归因于") && contrary.includes(q3Quote)
  );
  for (const [value, direction] of [
    ["21.0%", "下降"],
    ["25.3%", "持平"],
  ] as const) {
    const sentence = q3Quote
      .replace("29.9%", value)
      .replace(
        "the increase in utilization rate and the product mix change",
        "the product mix change"
      );
    const result = smicExplanation(fixture(3, sentence), "为什么毛利率改善？");
    assert.ok(
      result.includes(`本季毛利率环比${direction}归因于产品组合变化`) &&
        result.includes(sentence)
    );
  }
  const q2 = smicExplanation(fixture(2, q2Quote), hypothesis);
  assert.ok(
    q2.includes("平均售价提高和产品组合变化") &&
      q2.includes("未将产能利用率列为原因") &&
      q2.includes(q2Quote)
  );
  const q1 = smicExplanation(
    fixture(1, q1Quote),
    "Why did gross margin improve?"
  );
  assert.ok(q1.includes("产品组合变化和平均售价提高") && q1.includes(q1Quote));
  for (const q of [
    "毛利率为什么提高？",
    "和上季度相比，毛利率为什么上升？",
    "相比上季度，产能利用率提高是否带动本季毛利率改善？",
    "公司有没有解释这季毛利率变化的原因？",
    "最新一季毛利率为什么变化？",
    "Did higher utilization drive the improvement in gross margin?",
    "Why did gross margin rise compared with the previous quarter?",
    "本季毛利率改善的原因是什么？",
    "毛利率是因为产能利用率回升而改善的吗？",
    "Did capacity utilization drive gross margin?",
    "Was gross margin driven by capacity utilization?",
  ]) {
    assert.ok(smicExplanation(fixture(3, q3Quote), q).includes(q3Quote), q);
  }
});

test("a quarterly margin statement cannot explain another outcome, direction or period", () => {
  for (const question of [
    "为什么上季度毛利率提高了？",
    "Why did gross margin change last quarter?",
    "股价为什么跌了？",
    "股价下跌是因为毛利率下降吗？",
    "营收为何增长？",
    "毛利率提高是否带动了产能利用率？",
    "产能利用率上升是否因为毛利率改善？",
    "产能利用率为何上升？毛利率情况如何？",
    "Did gross margin drive utilization?",
    "Was utilization driven by gross margin?",
    "为何预计下季度毛利率提高？",
    "Why will gross margin improve next quarter?",
    "毛利率同比变化的原因是什么？",
    "为什么2025年三季度毛利率提高了？",
    "二季度毛利率为何提高？",
    "最新一季披露里，第一季度毛利率为何提高？",
    "Why did gross margin change in 2Q26?",
    "Why did gross margin improve in the second quarter?",
  ]) {
    const answer = smicExplanation(fixture(3, q3Quote), question);
    assert.ok(
      answer.includes("不足以确认") && !answer.includes(q3Quote),
      question
    );
  }
});

test("attribution must be stated within one actual-results bullet for both matching quarters", () => {
  for (const sentence of [
    q3Quote.replace("Gross margin", "Gross profit"),
    q3Quote.replace("in 2Q26", "in 3Q25"),
    q3Quote.replace("in 3Q26.", "in 4Q26."),
    q3Quote.replace(", due to", ". The change was due to"),
    q3Quote.replace(", due to", ". ▪ Revenue rose due to"),
    `We expect ${q3Quote}`,
  ]) {
    const answer = smicExplanation(fixture(3, sentence), "毛利率变化的原因？");
    assert.ok(
      answer.includes("未提取到") && !answer.includes("原文"),
      sentence
    );
  }
  const report = fixture(3, q3Quote);
  const page = report.pages[3] ?? "";
  for (const heading of [
    "Fourth Quarter 2026 Operating Results",
    "Third Quarter 2025 Operating Results",
    "Third Quarter 2026 Outlook",
  ]) {
    const answer = smicExplanation(
      {
        ...report,
        pages: [page.replace("Third Quarter 2026 Operating Results", heading)],
      },
      "毛利率为何变动？"
    );
    assert.ok(answer.includes("未提取到") && !answer.includes("原文"), heading);
  }
  const unknown = q3Quote.replace(
    "the increase in utilization rate and the product mix change",
    "lower energy costs"
  );
  const answer = smicExplanation(fixture(3, unknown), "毛利率为何变动？");
  assert.ok(
    answer.includes("本季毛利率环比上升") &&
      answer.includes(unknown) &&
      !answer.includes("产能利用率提高") &&
      !answer.includes("未量化")
  );
});
