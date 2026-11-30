import { readFile } from "node:fs/promises";
import { createSmicClient } from "@milo/connectors/smic";
import { z } from "zod";
import { createResearchAgent, researchEvidence } from "../agents/index.js";
import {
  type SmicMetric,
  smicCatalog,
  smicMetricSchema,
  smicStatement,
} from "../workflows/smic-metrics.js";

const casesSchema = z
  .array(
    z.strictObject({
      question: z.string().min(1),
      criteria: z.string().optional(),
      expected: z.array(smicMetricSchema),
    })
  )
  .min(1);
const cases = casesSchema.parse(
  JSON.parse(
    await readFile(
      new URL("../../../../evals/smic-selection.json", import.meta.url),
      "utf8"
    )
  )
);
const model = process.env.MILO_TEST_OLLAMA_MODEL || "qwen2.5:1.5b";
const agent = createResearchAgent(model);
const report = await createSmicClient().readQuarter(
  2026,
  3,
  AbortSignal.timeout(60_000)
);
if (report.accession !== "smic-2026q3-47def3df22eaaa2b") {
  throw new Error(
    "SMIC has revised the reference PDF. Review the examples against that edition before scoring."
  );
}
const statements = new Map(
  smicMetricSchema.options.map(
    (metric) => [metric, smicStatement(report, metric)] as const
  )
);
// Independent reference values from the pinned quarterly release.
const anchors = {
  grossMargin: ["29.9%", "第 1 页"],
  revenue: ["3,190.0", "第 1 页"],
  utilization: ["97.3%", "第 5 页"],
  netProfit: ["650.925 百万美元", "第 4 页"],
  operatingCashFlow: ["1,182.208 百万美元", "第 8 页"],
};
for (const [metric, statement] of statements) {
  if (!anchors[metric].every((part) => statement.includes(part))) {
    throw new Error(`No verified reference for ${metric} in the release`);
  }
}
process.stdout.write(`${model} · ${report.accession}\n`);
let passed = 0;
for (const item of cases) {
  const reads = new Set<SmicMetric>();
  let toolCalls = 0;
  // biome-ignore lint/performance/noAwaitInLoops: Run one case at a time against the local model.
  const citations = await researchEvidence(
    agent,
    {
      question: item.question,
      investmentProfile: item.criteria
        ? { horizon: "长期", criteria: item.criteria }
        : null,
    },
    (metrics) => {
      toolCalls += 1;
      for (const metric of metrics) {
        reads.add(metric);
      }
      return metrics.map((metric) => ({
        id: `F1-${metric}`,
        statement: smicStatement(report, metric),
      }));
    },
    new AbortController().signal,
    smicCatalog
  );
  const matched =
    (item.expected.length === 0 || toolCalls > 0) &&
    reads.size === item.expected.length &&
    citations.length === item.expected.length &&
    item.expected.every(
      (metric) =>
        reads.has(metric) &&
        citations.some(
          ({ id, statement }) =>
            id === `F1-${metric}` && statement === statements.get(metric)
        )
    );
  if (matched) {
    passed += 1;
  }
  const selected = citations.map(({ id }) => id).join(", ") || "∅";
  process.stdout.write(
    `${matched ? "PASS" : "FAIL"}  ${item.question}  tools=${toolCalls}  read=[${[...reads].join(", ")}]  cited=[${selected}]\n`
  );
}
process.stdout.write(`${passed}/${cases.length} passed\n${report.url}\n`);
if (passed < cases.length) {
  process.exitCode = 1;
}
