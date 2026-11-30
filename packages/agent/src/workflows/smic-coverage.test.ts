import assert from "node:assert/strict";
import test from "node:test";
import { Mastra } from "@mastra/core/mastra";
import type { SmicReport } from "@milo/connectors/smic";
import { createSmicReview } from "./smic.js";

const report: SmicReport = {
  year: 2026,
  quarter: 3,
  filedOn: "2026-11-12",
  url: "https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf",
  accession: "smic-2026q3-47def3df22eaaa2b",
  pages: [
    "Amounts in US Dollars. Revenue was $3,190.0 million in 3Q26, compared to $3,005.6 million in 2Q26, and $2,381.8 million in 3Q25.",
    "",
    "",
    "Summary of Third Quarter 2026 Operating Results Amounts in US$ thousands, except for earnings per share 3Q26 2Q26 QoQ 3Q25 YoY Profit for the period 650,925 733,219 -11.2% 315,466 106.3%",
    "",
    "",
    "",
    "Cash Flow Amounts in US$ thousands 3Q26 2Q26 Net cash generated from operating activities 1,182,208 2,522,116",
  ],
};

test("the earnings review summarizes comparable measures and names what the mandate still lacks", async () => {
  const review = createSmicReview({
    review: () => Promise.resolve({ reports: [report], hasMore: false }),
  });
  const runtime = new Mastra({ workflows: { review }, logger: false });
  try {
    const read = async (question: string) => {
      const result = await (await review.createRun()).start({
        inputData: {
          source: "smic",
          issuerId: "688981",
          latestAccession: null,
          question,
          investmentProfile: { horizon: "多年", criteria: "看营收" },
        },
      });
      assert.ok(result.status === "success");
      const summary = result.result.findings[0]?.summary;
      assert.ok(summary);
      return summary;
    };
    const trio = "中芯国际本季营收增长有没有转化为净利润和经营现金流？";
    const quarterly =
      "与上季相比，营收上升，合并净利润下降，经营活动现金流量净额下降。";
    assert.ok((await read(trio)).includes(quarterly));
    const both = await read("营收、净利润与经营现金流同比和环比如何？");
    assert.ok(both.includes(quarterly));
    assert.ok(!both.includes("与去年同期相比，"));
    assert.ok(both.includes("经营活动现金流量净额：本次公告未提取到"));
    const split = await read("营收同比、经营现金流环比如何？");
    assert.ok(!split.includes("相比，营收"));
    const partial = await read("营收和自由现金流如何？");
    assert.ok(
      partial.includes("3,190.0") && partial.includes("本次未核对自由现金流")
    );
    const delegated = await read("按我的投资原则核对归母净利润");
    assert.ok(
      delegated.includes("本次未核对归母净利润") &&
        !delegated.includes("3,190.0")
    );
  } finally {
    await runtime.shutdown();
  }
});
