import assert from "node:assert/strict";
import test from "node:test";
import { Mastra } from "@mastra/core/mastra";
import type { SmicReport } from "@milo/connectors/smic";
import { createResearchAgent, researchEvidence } from "../agents/index.js";
import { createSmicReview } from "./smic.js";
import { smicCatalog, smicStatement } from "./smic-metrics.js";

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
    "- 4 - Summary of Third Quarter 2026 Operating Results ▪ Gross margin was 29.9% in 3Q26, compared to 25.3% in 2Q26, due to the increase in utilization rate and the product mix change in 3Q26.",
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
  const directoryCursors: (string | null)[] = [];
  const wf = createSmicReview({
    review: (cursor) => {
      directoryCursors.push(cursor);
      return Promise.resolve({ reports: [report], hasMore: false });
    },
  });
  const m = new Mastra({ workflows: { wf }, logger: false });
  const base = {
    source: "smic" as const,
    issuerId: "688981" as const,
    latestAccession: null,
    investmentProfile: { horizon: "多年", criteria: "核对毛利率和产能利用率" },
  };
  try {
    const run = (
      question: string,
      followUp?: { question: string; afterFiledOn: string }
    ) =>
      wf
        .createRun()
        .then((r) => r.start({ inputData: { ...base, question, followUp } }));
    const q = await run("这季营收变了吗？", {
      question: "下期产能利用率有改善吗？",
      afterFiledOn: "2026-08-13",
    });
    assert.ok(q.status === "success");
    const [first] = q.result.findings;
    assert.equal(first?.source, "smic");
    assert.ok(first?.summary.includes("3,190.0"));
    assert.ok(!first.summary.includes("利用率"));
    const [answer] = q.result.followUps ?? [];
    assert.equal(answer?.accession, report.accession);
    assert.ok(
      answer?.summary.includes("97.3%") &&
        answer.summary.includes("公告第 5 页")
    );
    assert.ok(!answer.summary.includes("3,190.0"));
    assert.deepEqual(directoryCursors, [null]);
    const p = await run("按我的投资原则核对最新披露");
    assert.ok(p.status === "success");
    assert.equal(p.result.followUps, undefined);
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

test("SMIC follow-ups skip same-day and older disclosures and report gaps in the later PDF", async () => {
  const sameDay = {
    ...report,
    filedOn: "2026-08-13",
    quarter: 2 as const,
    accession: "smic-2026q2-47def3df22eaaa2b",
  };
  const older = {
    ...report,
    filedOn: "2026-05-13",
    quarter: 1 as const,
    accession: "smic-2026q1-47def3df22eaaa2b",
  };
  let reads = 0;
  const wf = createSmicReview({
    review: (cursor) => {
      reads += 1;
      return Promise.resolve({
        reports:
          cursor === report.accession
            ? []
            : [older, sameDay, { ...report, pages: report.pages.slice(0, 1) }],
        hasMore: false,
      });
    },
  });
  const mastra = new Mastra({ workflows: { wf }, logger: false });
  try {
    const run = (question: string, latestAccession: string | null) =>
      wf.createRun().then((r) =>
        r.start({
          inputData: {
            source: "smic",
            issuerId: "688981",
            latestAccession,
            question: "只看营收",
            followUp: { question, afterFiledOn: sameDay.filedOn },
          },
        })
      );
    const missing = await run("产能利用率呢？", null);
    assert.ok(missing.status === "success");
    assert.equal(missing.result.findings.length, 3);
    assert.deepEqual(
      missing.result.followUps?.map(({ accession }) => accession),
      [report.accession]
    );
    assert.ok(missing.result.followUps?.[0]?.summary.includes("未提取到"));
    assert.ok(missing.result.findings[2]?.summary.includes("3,190.0"));
    const unsupported = await run("客户名单怎么变了？", null);
    assert.ok(
      unsupported.status === "success" &&
        unsupported.result.followUps?.[0]?.summary.includes("尚未找到")
    );
    const noNewReports = await run("产能利用率呢？", report.accession);
    assert.ok(noNewReports.status === "success");
    assert.deepEqual(noNewReports.result.followUps, []);
    assert.equal(reads, 3);
  } finally {
    await mastra.shutdown();
  }
});

function modelFixture(args: unknown, answer: string) {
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
        arguments: JSON.stringify(args),
      },
    };
    const message =
      completions === 1
        ? { role: "assistant", content: "", tool_calls: [toolCall] }
        : {
            role: "assistant",
            content: answer,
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
  return createResearchAgent("fixture", request);
}

test("a model-only metric choice cannot present a director appointment as a financial finding", async () => {
  const agent = modelFixture(
    { metrics: ["grossMargin"] },
    JSON.stringify({ evidenceIds: ["F1-grossMargin"] })
  );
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

test("the local evidence tool accepts catalog arrays and publishes only values returned by its reader", async () => {
  const question = "产能利用率有变化吗？";
  const answer = JSON.stringify({
    evidenceIds: ["F1-grossMargin", "F1-utilization", "unseen: 999%"],
    statement: "利用率为 999%",
  });
  const run = async (args: unknown) => {
    const inspected: string[] = [];
    const published = await researchEvidence(
      modelFixture(args, answer),
      { question },
      (metrics) => {
        inspected.push(...metrics);
        return metrics.map((metric) => ({
          id: `F1-${metric}`,
          statement: smicStatement(report, metric),
        }));
      },
      new AbortController().signal,
      smicCatalog
    );
    return { inspected, published };
  };
  const valid = await run({ metrics: ["utilization"] });
  assert.deepEqual(valid.inspected, ["utilization"]);
  assert.deepEqual(valid.published, [
    {
      id: "F1-utilization",
      statement: smicStatement(report, "utilization"),
    },
  ]);
  const rejected = await Promise.all([
    run({ metric: "utilization" }),
    run({ metrics: ["utilization"], issuer: "another issuer" }),
    run({ metrics: ["invented"] }),
  ]);
  for (const result of rejected) {
    assert.deepEqual(result, { inspected: [], published: [] });
  }
});

test("each question independently receives an issuer quotation even when a model supplies its own explanation", async () => {
  const agent = modelFixture(
    { metrics: ["grossMargin"] },
    JSON.stringify({
      evidenceIds: ["F1-grossMargin"],
      explanation: "来自虚构补贴",
    })
  );
  const wf = createSmicReview(
    { review: () => Promise.resolve({ reports: [report], hasMore: false }) },
    agent
  );
  const mastra = new Mastra({
    agents: { agent },
    workflows: { wf },
    logger: false,
  });
  const run = async (question: string, followUp: string) => {
    const result = await (await wf.createRun()).start({
      inputData: {
        source: "smic",
        issuerId: "688981",
        latestAccession: null,
        question,
        followUp: { question: followUp, afterFiledOn: "2026-08-13" },
      },
    });
    assert.ok(result.status === "success");
    const filing = result.result.findings[0]?.summary;
    const follow = result.result.followUps?.[0]?.summary;
    assert.ok(
      filing && follow && !filing.includes("虚构") && !follow.includes("虚构")
    );
    return { filing, follow };
  };
  try {
    const first = await run("为什么毛利率回升？", "毛利率比上一季提高多少？");
    assert.ok(
      first.filing.includes("公告第 4 页") &&
        first.filing.includes("本机 Agent 已查阅")
    );
    assert.ok(
      first.follow.includes("公告第 1 页") &&
        !first.follow.includes("公告第 4 页")
    );
    const next = await run(
      "毛利率比上一季提高多少？",
      "产能利用率上升是否带动毛利率改善？"
    );
    assert.ok(!next.filing.includes("公告第 4 页"));
    assert.ok(
      next.follow.includes("产能利用率提高和产品组合变化") &&
        next.follow.includes("公告第 4 页")
    );
  } finally {
    await mastra.shutdown();
  }
});
