import assert from "node:assert/strict";
import test from "node:test";
import { Mastra } from "@mastra/core/mastra";
import type { SmicReport } from "@milo/connectors/smic";
import { filingCitations } from "@milo/contracts";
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
    const read = async (question: string, criteria = "看营收") => {
      const result = await (await review.createRun()).start({
        inputData: {
          source: "smic",
          issuerId: "688981",
          latestAccession: null,
          question,
          investmentProfile: { horizon: "多年", criteria },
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
    const profit = await read("中芯国际最新一季合并净利润环比变了多少？");
    assert.ok(
      profit.includes("环比减少 82.294 百万美元（11.22%）。来源：公告第 4 页")
    );
    const cash = await read(
      "中芯国际最新一季的经营活动现金流量净额同比有什么变化？"
    );
    assert.ok(
      cash.includes("未提取到本期（3Q26）与去年同期（3Q25）可核对的同比数值")
    );
    const owner = await read(
      "按我的投资原则核对最新一季度",
      "核对合并净利润同比"
    );
    assert.ok(
      owner.includes("去年同期（3Q25）为 315.466 百万美元") &&
        !owner.includes("环比")
    );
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

const yearAgo: SmicReport = {
  year: 2025,
  quarter: 3,
  filedOn: "2025-11-13",
  url: "https://smic.cdn.shwebspace.com/uploads/6915b489/ER_EN.pdf",
  accession: "smic-2025q3-cb942330012a8dc4",
  pages: [
    ...new Array<string>(7).fill(""),
    "Cash Flow Amounts in US$ thousands 3Q25 2Q25 Net cash generated from operating activities 941,112 1,069,672",
  ],
};

test("a requested cash-flow comparison shares a supporting filing across personal criteria and eligible follow-ups", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: new Date("2026-12-31T15:59:59Z"),
  });
  const questions = {
    cash: "今年最新一季的经营活动现金流量净额同比有什么变化？",
    all: "本季营收、净利润和经营现金流同比和环比如何？",
  };
  const reads: number[][] = [];
  const review = createSmicReview({
    review: (cursor) =>
      Promise.resolve({
        reports: cursor === report.accession ? [] : [report],
        hasMore: false,
      }),
    findQuarter: (year, quarter, signal) => {
      signal.throwIfAborted();
      reads.push([year, quarter]);
      return Promise.resolve(yearAgo);
    },
  });
  const runtime = new Mastra({ workflows: { review }, logger: false });
  try {
    const run = async (
      question: string,
      afterFiledOn = "2026-08-13",
      latestAccession: string | null = null
    ) => {
      const result = await (await review.createRun()).start({
        inputData: {
          source: "smic",
          issuerId: "688981",
          question,
          latestAccession,
          investmentProfile: { criteria: questions.all, horizon: "多年" },
          followUp: { question: questions.cash, afterFiledOn },
        },
      });
      assert.ok(result.status === "success");
      return result.result;
    };
    const both = await run("按我的投资原则核对最新披露");
    assert.deepEqual(reads, [[2025, 3]]);
    assert.equal(both.hasMore, false);
    assert.deepEqual(
      both.findings.map((f) => f.accession),
      [report.accession]
    );
    assert.deepEqual(
      both.followUps?.map((f) => f.accession),
      [report.accession]
    );
    for (const summary of [
      both.findings[0]?.summary,
      both.followUps?.[0]?.summary,
    ]) {
      assert.ok(summary);
      assert.ok(summary.includes("同比增加 241.096 百万美元（25.62%）"));
      assert.ok(summary.includes("公告第 8 页"));
      assert.ok(
        summary.includes(`${yearAgo.url}#page=8 "${yearAgo.accession}"`)
      );
    }
    assert.ok(
      both.findings[0]?.summary.includes(
        "与去年同期相比，营收上升，合并净利润上升，经营活动现金流量净额上升。"
      )
    );
    const followOnly = await run("只看营收同比");
    assert.equal(reads.length, 2);
    assert.ok(!followOnly.findings[0]?.summary.includes(yearAgo.url));
    assert.ok(followOnly.followUps?.[0]?.summary.includes(yearAgo.url));
    const sameDay = await run("经营现金流环比如何？", report.filedOn);
    assert.deepEqual(sameDay.followUps, []);
    assert.ok(!sameDay.findings[0]?.summary.includes("去年同期"));
    const noNew = await run(questions.cash, report.filedOn, report.accession);
    assert.deepEqual(noNew.findings, []);
    assert.deepEqual(noNew.followUps, []);
    await run("2024 年第一季度经营现金流同比", report.filedOn);
    assert.equal(reads.length, 2);
    // The same outstanding mandate and follow-up now refer to a new calendar year in Shanghai.
    t.mock.timers.setTime(new Date("2026-12-31T16:00:00Z").getTime());
    const nextYear = await run(questions.cash);
    assert.ok(
      nextYear.findings[0]?.summary.includes("当前依据不足以核对所问期间")
    );
    assert.ok(
      nextYear.followUps?.[0]?.summary.includes("当前依据不足以核对所问期间")
    );
    assert.equal(reads.length, 2);
    const original =
      "中芯国际最新一季经营现金流同比变化如何？请列出原始金额，并附上两季对应数字的原文页码链接。";
    const [finding] = (await run(original, report.filedOn)).findings;
    assert.ok(finding);
    assert.ok(
      finding.summary.includes("1,182.208 百万美元") &&
        finding.summary.includes("941.112 百万美元") &&
        finding.summary.includes("25.62%")
    );
    assert.deepEqual(
      filingCitations(finding.summary, finding).flatMap((part) =>
        typeof part === "string" ? [] : [part.href]
      ),
      [`${report.url}#page=8`, `${yearAgo.url}#page=8`]
    );
  } finally {
    await runtime.shutdown();
  }
});

test("a transient archive failure can be retried at the original cursor; an absent or incompatible filing publishes an explicit gap", async () => {
  let attempts = 0;
  const cursors: (string | null)[] = [];
  const review = createSmicReview({
    review: (cursor) => {
      cursors.push(cursor);
      return Promise.resolve({ reports: [report], hasMore: true });
    },
    findQuarter: () => {
      attempts += 1;
      if (attempts === 1) {
        return Promise.reject(new Error("archive temporarily unavailable"));
      }
      if (attempts === 2) {
        return Promise.resolve(yearAgo);
      }
      return Promise.resolve(
        attempts === 3 ? null : { ...yearAgo, pages: ["No comparable row"] }
      );
    },
  });
  const runtime = new Mastra({ workflows: { review }, logger: false });
  try {
    const cursor = "smic-2026q2-3063946fe4c171a4";
    const read = async () =>
      (await review.createRun()).start({
        inputData: {
          source: "smic",
          issuerId: "688981",
          latestAccession: cursor,
          question: "经营现金流同比如何？",
        },
      });
    assert.equal((await read()).status, "failed");
    const check = async (expected: string) => {
      const result = await read();
      assert.ok(result.status === "success" && result.result.hasMore);
      assert.deepEqual(
        result.result.findings.map((f) => f.accession),
        [report.accession]
      );
      const summary = result.result.findings[0]?.summary;
      assert.ok(summary);
      assert.ok(summary.includes(expected));
      assert.equal(summary.includes(yearAgo.url), expected === "25.62%");
    };
    await check("25.62%");
    await check("目录中未找到");
    await check("未能从归档公告核实");
    assert.deepEqual(cursors, new Array<string>(4).fill(cursor));
  } finally {
    await runtime.shutdown();
  }
});
