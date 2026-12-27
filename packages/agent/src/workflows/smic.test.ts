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

for (const [scenario, criteria, utilization] of [
  ["a replacement principle", "不再关注毛利率，只看产能利用率", true],
  ["a negative-only principle", "不要核对毛利率", false],
  ["a cleared profile", null, false],
] as const) {
  test(`SMIC delegated review keeps model-selected metrics within ${scenario}`, async () => {
    const agent = modelFixture(
      { metrics: ["grossMargin", "revenue"] },
      JSON.stringify({ evidenceIds: ["F1-grossMargin", "F1-revenue"] })
    );
    const wf = createSmicReview(
      { review: async () => ({ reports: [report], hasMore: false }) },
      agent
    );
    const m = new Mastra({
      agents: { agent },
      workflows: { wf },
      logger: false,
    });
    try {
      const result = await (await wf.createRun()).start({
        inputData: {
          source: "smic",
          issuerId: "688981",
          latestAccession: null,
          question: "按我的投资原则核对最新披露",
          investmentProfile: criteria ? { horizon: "5年", criteria } : null,
        },
      });
      assert.ok(result.status === "success");
      const summary = result.result.findings[0]?.summary;
      assert.ok(summary);
      assert.ok(
        !(summary.includes("29.9%") || summary.includes("3,190.0")),
        summary
      );
      assert.equal(summary.includes("97.3%"), utilization, summary);
      assert.equal(summary.includes("公告第 5 页"), utilization, summary);
    } finally {
      await m.shutdown();
    }
  });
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
        followUp: {
          question: "这个指标现在怎样？",
          afterFiledOn: firstQuarter.filedOn,
          evidence: {
            summary: smicStatement(firstQuarter, "grossMargin"),
            followUpSummary: smicStatement(firstQuarter, "utilization"),
          },
        },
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
    const clarification = result.result.followUps?.[0]?.summary ?? "";
    assert.ok(
      clarification.includes("毛利率") && clarification.includes("产能利用率")
    );
    assert.ok(
      !(clarification.includes("29.9%") || clarification.includes("97.3%"))
    );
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

// Excerpts from pages 1 and 5 of the Q1 release. Margin moved in opposite directions
// against the prior quarter and the same quarter of the prior year.
const firstQuarter: SmicReport = {
  year: 2026,
  quarter: 1,
  filedOn: "2026-05-14",
  accession: "smic-2026q1-64901d4c50f4dabb",
  url: "https://smic.cdn.shwebspace.com/uploads/6a057e3f/ER_EN.pdf",
  pages: [
    "Amounts in US Dollars. Revenue was $2,505.5 million in 1Q26, compared to $2,488.7 million in 4Q25, and $2,247.2 million in 1Q25. Gross margin was 20.1% in 1Q26, compared to 19.2% in 4Q25 and 22.5% in 1Q25.",
    "",
    "",
    "- 4 - Summary of First Quarter 2026 Operating Results ▪ Gross margin was 20.1% in 1Q26, compared to 19.2% in 4Q25, due to the product mix change and the increase of average selling price in 1Q26.",
    "Shipment and Utilization 1Q26 4Q25 QoQ 1Q25 YoY Wafer shipments (1) 2,509,137 2,514,970 -0.2% 2,292,153 9.5% Utilization rate (2) 93.1% 95.7% 89.6% Notes:",
  ],
};

test("the published Q1 figures follow the requested basis, even when the two comparisons reverse direction", () => {
  for (const question of [
    "中芯国际毛利率同比提高了吗？",
    "和去年同期相比，毛利率如何？",
    "How did gross margin change year-over-year?",
    "Gross margin compared with the same quarter last year?",
    "gross margin Y/Y?",
  ]) {
    const result = smicStatement(firstQuarter, "grossMargin", question);
    assert.ok(
      result.includes(
        "去年同期（1Q25）为 22.5%，同比减少 2.4 个百分点。来源：公告第 1 页"
      ) && !result.includes("环比"),
      question
    );
  }
  for (const question of [
    "毛利率环比怎么样？",
    "How did gross margin change from the previous quarter?",
    "毛利率如何？",
  ]) {
    assert.ok(
      smicStatement(firstQuarter, "grossMargin", question).includes(
        "上季（4Q25）为 19.2%，环比增加 0.9 个百分点"
      ),
      question
    );
  }
  const readmeQuestion = "和上季度相比，中芯国际的毛利率和产能利用率怎么变了？";
  assert.ok(
    smicStatement(report, "grossMargin", readmeQuestion).includes(
      "环比增加 4.6"
    )
  );
  assert.ok(
    smicStatement(report, "utilization", readmeQuestion).includes(
      "环比增加 3.6"
    )
  );
  const dual = smicStatement(
    firstQuarter,
    "grossMargin",
    "毛利率同比和环比分别怎样？"
  );
  assert.ok(dual.includes("环比增加 0.9") && dual.includes("同比减少 2.4"));
  const split = "毛利率同比、产能利用率环比各怎样？";
  assert.ok(
    !smicStatement(firstQuarter, "grossMargin", split).includes("环比")
  );
  assert.ok(
    !smicStatement(firstQuarter, "utilization", split).includes("同比")
  );
  assert.ok(
    smicStatement(
      firstQuarter,
      "utilization",
      "毛利率和产能利用率同比"
    ).includes(
      "去年同期（1Q25）为 89.6%，同比增加 3.5 个百分点。来源：公告第 5 页"
    )
  );
  assert.ok(
    smicStatement(firstQuarter, "revenue", "revenue growth YoY").includes(
      "同比增加 258.3 百万美元（11.49%）"
    )
  );
});

test("a SMIC follow-up carries the prior metric but honors the investor's new comparison", async () => {
  const wf = createSmicReview({
    review: () => Promise.resolve({ reports: [report], hasMore: false }),
  });
  const runtime = new Mastra({ workflows: { wf }, logger: false });
  try {
    const previous = smicStatement(
      firstQuarter,
      "utilization",
      "产能利用率同比如何？"
    );
    const outcome = await (await wf.createRun()).start({
      inputData: {
        source: "smic",
        issuerId: "688981",
        latestAccession: firstQuarter.accession,
        question: "毛利率怎么样？",
        followUp: {
          question: "这个指标环比呢？",
          afterFiledOn: firstQuarter.filedOn,
          evidence: { summary: previous },
        },
      },
    });
    assert.ok(outcome.status === "success");
    const summary = outcome.result.followUps?.[0]?.summary;
    assert.ok(summary);
    assert.ok(
      summary.includes("产能利用率") &&
        summary.includes("97.3%") &&
        summary.includes("环比增加 3.6")
    );
    assert.ok(!(summary.includes("同比") || summary.includes("93.1%")));
  } finally {
    await runtime.shutdown();
  }
});

test("withheld, shifted or incompatible periods cannot supply a requested year-over-year figure", () => {
  for (const reportText of [
    firstQuarter.pages[0]?.replace(" and 22.5% in 1Q25", "") ?? "",
    firstQuarter.pages[0]?.replace("22.5% in 1Q25", "22.5% in 2Q25") ?? "",
  ]) {
    const text = smicStatement(
      { ...firstQuarter, pages: [reportText] },
      "grossMargin",
      "毛利率同比如何？"
    );
    assert.ok(
      text.includes("未提取到") &&
        text.includes("去年同期（1Q25）") &&
        !text.includes("环比")
    );
  }
  const table =
    "- 4 - Summary of First Quarter 2026 Operating Results Amounts in US$ thousands, except for earnings per share 1Q26 4Q25 QoQ 1Q25 YoY Revenue 2,505,487 2,488,710 0.7% 2,247,201 11.5% Cost of sales (2,001,884) (2,010,589) -0.4% (1,741,333) 15.0% Gross margin 20.1% 19.2% 22.5% Earnings per share";
  const tableOnly = { ...firstQuarter, pages: ["", "", "", table] };
  assert.ok(
    smicStatement(tableOnly, "grossMargin", "同比").includes(
      "同比减少 2.4 个百分点。来源：公告第 4 页"
    )
  );
  assert.ok(
    smicStatement(tableOnly, "revenue", "同比").includes(
      "去年同期（1Q25）为 2,247.201 百万美元"
    )
  );
  assert.ok(
    smicStatement(
      { ...tableOnly, pages: ["", table.replace("QoQ 1Q25", "QoQ 1Q24")] },
      "grossMargin",
      "同比"
    ).includes("未提取到")
  );
  for (const row of [
    firstQuarter.pages[4]?.replace(" 89.6% Notes:", " Notes:") ?? "",
    firstQuarter.pages[4]?.replace("QoQ 1Q25", "QoQ 3Q25") ?? "",
    firstQuarter.pages[4]?.replace(
      " 89.6% Notes:",
      " -2.6% 89.6% 3.5% Notes:"
    ) ?? "",
  ]) {
    assert.ok(
      smicStatement(
        { ...firstQuarter, pages: [row] },
        "utilization",
        "利用率同比？"
      ).includes("未提取到")
    );
  }
  for (const q of [
    "全年毛利率同比增长了吗？",
    "How did FY2026 gross margin compare to FY2025?",
    "毛利率与行业相比如何？",
    "2024 年二季度毛利率提高多少？",
    "去年全年营收和毛利率同比",
    "Gross margin compared to budget?",
    "今年毛利率变动多少？",
    "How did gross margin change this year?",
  ]) {
    const text = smicStatement(firstQuarter, "grossMargin", q);
    assert.ok(
      text.includes("当前依据不足") &&
        !text.includes("增加") &&
        !text.includes("减少"),
      q
    );
  }
});

test("model-selected evidence and deterministic follow-ups use their own comparison and cannot reattribute a YoY change", async () => {
  await Promise.all(
    [
      undefined,
      modelFixture(
        { metrics: ["grossMargin"] },
        JSON.stringify({
          evidenceIds: ["F1-grossMargin"],
          statement: "同比提高了99个百分点",
        })
      ),
    ].map(async (agent) => {
      const wf = createSmicReview(
        {
          review: () =>
            Promise.resolve({ reports: [firstQuarter], hasMore: false }),
        },
        agent
      );
      const mastra = new Mastra({
        workflows: { wf },
        ...(agent && { agents: { agent } }),
        logger: false,
      });
      try {
        const outcome = await (await wf.createRun()).start({
          inputData: {
            source: "smic",
            issuerId: "688981",
            latestAccession: null,
            question:
              "Why did gross margin change vs the same quarter last year?",
            followUp: {
              question: "毛利率和产能利用率环比呢？",
              afterFiledOn: "2026-02-01",
            },
          },
        });
        assert.ok(outcome.status === "success");
        const finding = outcome.result.findings[0]?.summary ?? "";
        const followUp = outcome.result.followUps?.[0]?.summary ?? "";
        assert.ok(
          finding.includes("同比减少 2.4") &&
            !finding.includes("环比") &&
            !finding.includes("99个百分点") &&
            !finding.includes("产品组合变化")
        );
        assert.ok(
          followUp.includes("环比增加 0.9") &&
            followUp.includes("环比减少 2.6") &&
            !followUp.includes("同比")
        );
        if (agent) {
          assert.ok(finding.includes("本机 Agent 已查阅"));
        }
      } finally {
        await mastra.shutdown();
      }
    })
  );
});

test("same SMIC filing can trigger a decline check independent of the main question or lack a year-ago comparator", async () => {
  const fixture = {
    ...report,
    pages: [
      "Gross margin was 20.0% in 3Q26, compared to 19.5% in 2Q26 and 25.0% in 3Q25.",
      ...report.pages.slice(1),
    ],
  };
  const wf = createSmicReview({
    review: () => Promise.resolve({ reports: [fixture], hasMore: false }),
  });
  const m = new Mastra({ workflows: { wf }, logger: false });
  try {
    const run = async (watchMetric: "revenue" | "grossMargin") => {
      const job = await wf.createRun();
      const result = await job.start({
        inputData: {
          source: "smic",
          issuerId: "688981",
          question: "产能利用率环比如何？",
          watchMetric,
          latestAccession: null,
        },
      });
      assert.ok(result.status === "success");
      return result.result.findings[0];
    };
    const decline = await run("grossMargin");
    assert.equal(decline?.watch?.outcome, "triggered");
    assert.ok(decline?.watch?.evidence.includes("25.0%"));
    assert.ok(decline?.watch?.evidence.includes("公告第 1 页"));
    assert.ok(decline?.summary.includes("97.3%"));
    assert.equal((await run("revenue"))?.watch?.outcome, "unknown");
  } finally {
    await m.shutdown();
  }
});
