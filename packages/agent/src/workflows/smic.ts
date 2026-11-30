import { createStep, createWorkflow } from "@mastra/core/workflows";
import { createSmicClient } from "@milo/connectors/smic";
import {
  investmentPreferencesSchema,
  smicFilingEvidenceSchema,
} from "@milo/contracts";
import { z } from "zod";
import { type createResearchAgent, researchEvidence } from "../agents/index.js";
import { usesOwnerCriteria } from "./metric-selector.js";
import {
  matchSmicMetrics,
  type SmicMetric,
  smicMetricSchema,
  smicStatement,
} from "./smic-metrics.js";

const input = z.object({
  source: z.literal("smic"),
  issuerId: z.literal("688981"),
  question: z.string().min(1).max(2000),
  latestAccession: smicFilingEvidenceSchema.shape.accession.nullable(),
  investmentProfile: investmentPreferencesSchema.nullish(),
});
export type SmicReviewInput = z.infer<typeof input>;
const output = z.object({
  findings: z.array(smicFilingEvidenceSchema),
  hasMore: z.boolean(),
});
const catalog = {
  schema: smicMetricSchema,
  description:
    "Read reported quarterly figures from SMIC's earnings PDF. grossMargin means gross profit margin, utilization means fab capacity utilization rate, and revenue means the company's quarterly sales.",
};
const chineseQuarter = ["一", "二", "三", "四"];

export function createSmicReview(
  client = createSmicClient(),
  agent?: ReturnType<typeof createResearchAgent>
) {
  const inspect = createStep({
    id: "inspect-smic-earnings",
    inputSchema: input,
    outputSchema: output,
    execute: async ({ inputData, abortSignal }) => {
      const { reports, hasMore } = await client.review(
        inputData.latestAccession,
        abortSignal
      );
      if (!reports.length) {
        return { findings: [], hasMore };
      }
      const explicit = matchSmicMetrics(inputData.question);
      const delegated = usesOwnerCriteria(inputData.question);
      const metrics =
        explicit.length || !delegated
          ? explicit
          : matchSmicMetrics(inputData.investmentProfile?.criteria ?? "");
      const lookup = (selected: SmicMetric[]) =>
        reports.flatMap((item, i) =>
          selected
            .filter((metric) => !metrics.length || metrics.includes(metric))
            .map((metric) => ({
              id: `F${i + 1}-${metric}`,
              statement: smicStatement(item, metric),
            }))
        );
      let evidence: { id: string; statement: string }[] = [];
      if (agent) {
        try {
          evidence = await researchEvidence(
            agent,
            {
              question: inputData.question,
              investmentProfile: delegated ? inputData.investmentProfile : null,
            },
            lookup,
            abortSignal,
            catalog
          );
        } catch {
          abortSignal.throwIfAborted();
        }
      }
      const findings = reports.map((item, i) => {
        const prefix = `F${i + 1}-`;
        const picked = evidence.filter((entry) => entry.id.startsWith(prefix));
        const notes = new Map(
          picked.map(({ id, statement }) => [id, statement])
        );
        for (const metric of metrics) {
          notes.set(prefix + metric, smicStatement(item, metric));
        }
        const summary = [
          inputData.latestAccession
            ? ""
            : "首次核对，以最近一期季度业绩公告作为起点。",
          picked.length ? "本机 Agent 已查阅所选披露指标。" : "",
          picked.length && !metrics.length
            ? "以下指标是本机模型选取的间接线索，尚不足以直接回答这项委托。"
            : "",
          notes.size
            ? [...notes.values()].join("\n")
            : "本次公告可核对季度营收、毛利率和产能利用率。尚未找到能核对当前委托的指标，请阅读原文。",
        ]
          .filter(Boolean)
          .join("\n");
        return {
          source: "smic" as const,
          accession: item.accession,
          form: "季度业绩公告" as const,
          filedOn: item.filedOn,
          title: `中芯国际 · ${item.year} 年第${chineseQuarter[item.quarter - 1]}季度业绩公告`,
          url: item.url,
          summary,
        };
      });
      return { findings, hasMore };
    },
  });
  return createWorkflow({
    id: "smic-earnings-review",
    inputSchema: input,
    outputSchema: output,
  })
    .then(inspect)
    .commit();
}
