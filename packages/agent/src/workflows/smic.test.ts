import assert from "node:assert/strict";
import test from "node:test";
import { Mastra } from "@mastra/core/mastra";
import type { SmicReport } from "@milo/connectors/smic";
import { createResearchAgent } from "../agents/index.js";
import { createSmicReview } from "./smic.js";
import { smicStatement } from "./smic-metrics.js";

const report: SmicReport = {
  year: 2026,
  quarter: 3,
  filedOn: "2026-11-12",
  url: "https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf",
  accession: "smic-2026q3-47def3df22eaaa2b",
  pages: [
    "Amounts in US Dollars. Revenue was $3,190.0 million in 3Q26, compared to $3,005.6 million in 2Q26. Gross margin was 29.9% in 3Q26, compared to 25.3% in 2Q26.",
    "Next quarter's gross margin is expected to be 26% to 28%.",
    "",
    "",
    "Shipment and Utilization 3Q26 2Q26 QoQ 3Q25 YoY Wafer shipments (1) 3,033,683 2,869,495 5.7% 2,499,465 21.4% Utilization rate (2) 97.3% 93.7% 95.8% Notes:",
  ],
};
test("SMIC compares the same metric and exact periods with a page reference", () => {
  assert.ok(
    smicStatement(report, "utilization").includes(
      "环比增加 3.6 个百分点。来源：公告第 5 页"
    )
  );
  assert.ok(smicStatement(report, "revenue").includes("184.4 百万美元"));
  assert.ok(
    smicStatement(report, "grossMargin").includes("环比增加 4.6 个百分点")
  );
  assert.ok(
    smicStatement({ ...report, quarter: 2 }, "grossMargin").includes("未提取到")
  );
  assert.ok(
    smicStatement(
      { ...report, pages: ["Outlook: Gross margin expected at 22% to 25%."] },
      "grossMargin"
    ).includes("未提取到")
  );
});
test("SMIC workflow honors owner's explicit quarterly question and delegated principles", async () => {
  const wf = createSmicReview({
    review: () => Promise.resolve({ reports: [report], hasMore: false }),
  });
  const m = new Mastra({ workflows: { wf }, logger: false });
  const base = {
    source: "smic" as const,
    issuerId: "688981" as const,
    latestAccession: null,
    investmentProfile: { horizon: "多年", criteria: "核对毛利率和产能利用率" },
  };
  try {
    const run = (question: string) =>
      wf.createRun().then((r) => r.start({ inputData: { ...base, question } }));
    const q = await run("这季营收变了吗？");
    assert.ok(q.status === "success");
    const [first] = q.result.findings;
    assert.equal(first?.source, "smic");
    assert.ok(first?.summary.includes("3,190.0"));
    assert.ok(!first.summary.includes("毛利率"));
    const p = await run("按我的投资原则核对最新披露");
    assert.ok(p.status === "success");
    const [personalized] = p.result.findings;
    assert.ok(
      personalized?.summary.includes("29.9%") &&
        personalized.summary.includes("97.3%")
    );
    const unknown = await run("先进工艺的客户名单是什么？");
    assert.ok(
      unknown.status === "success" &&
        unknown.result.findings[0]?.summary.includes("尚未找到")
    );
  } finally {
    await m.shutdown();
  }
});

test("a model-only metric choice cannot present a director appointment as a financial finding", async () => {
  let completions = 0;
  const request: typeof fetch = (url) => {
    if (String(url).endsWith("/api/status")) {
      return Promise.resolve(Response.json({ cloud: { disabled: true } }));
    }
    completions += 1;
    const toolCall = {
      id: "call-1",
      type: "function",
      function: {
        name: "read_evidence",
        arguments: JSON.stringify({ metrics: ["grossMargin"] }),
      },
    };
    const message =
      completions === 1
        ? { role: "assistant", content: "", tool_calls: [toolCall] }
        : {
            role: "assistant",
            content: JSON.stringify({ evidenceIds: ["F1-grossMargin"] }),
          };
    return Promise.resolve(
      Response.json({
        id: "test",
        object: "chat.completion",
        created: 1,
        model: "fixture",
        choices: [
          {
            index: 0,
            message,
            finish_reason: completions === 1 ? "tool_calls" : "stop",
          },
        ],
      })
    );
  };
  const agent = createResearchAgent("fixture", request);
  const wf = createSmicReview(
    { review: () => Promise.resolve({ reports: [report], hasMore: false }) },
    agent
  );
  const m = new Mastra({ agents: { agent }, workflows: { wf }, logger: false });
  try {
    const result = await (await wf.createRun()).start({
      inputData: {
        source: "smic",
        issuerId: "688981",
        question: "董事会任命了哪位独立董事？",
        latestAccession: null,
      },
    });
    assert.ok(result.status === "success");
    assert.equal(completions, 2);
    const [evidence] = result.result.findings;
    assert.ok(evidence);
    assert.ok(
      evidence.summary.includes("间接线索") &&
        evidence.summary.includes("尚不足以直接回答")
    );
    assert.ok(evidence.summary.includes("29.9%"));
  } finally {
    await m.shutdown();
  }
});
