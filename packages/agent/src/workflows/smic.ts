import { createStep, createWorkflow } from "@mastra/core/workflows";
import { createSmicClient, type SmicReport } from "@milo/connectors/smic";
import {
  filingFollowUpSchema,
  investmentPreferencesSchema,
  smicFilingEvidenceSchema,
} from "@milo/contracts";
import { z } from "zod";
import type { createResearchAgent } from "../agents/index.js";
import {
  asksForExplanation,
  followUpInput,
  inspectFollowUp,
  inspectQuestion,
} from "./disclosure-question.js";
import { usesOwnerCriteria } from "./metric-selector.js";
import { hasSmicPeriod } from "./smic-comparison.js";
import { smicExplanation } from "./smic-explanation.js";
import {
  matchSmicMetrics,
  smicCatalog,
  smicStatement,
} from "./smic-metrics.js";

const input = z.object({
  source: z.literal("smic"),
  issuerId: z.literal("688981"),
  question: z.string().min(1).max(2000),
  latestAccession: smicFilingEvidenceSchema.shape.accession.nullable(),
  investmentProfile: investmentPreferencesSchema.nullish(),
  followUp: followUpInput,
});
export type SmicReviewInput = z.infer<typeof input>;
const output = z.object({
  findings: z.array(smicFilingEvidenceSchema),
  followUps: z.array(filingFollowUpSchema).optional(),
  hasMore: z.boolean(),
});
const chineseQuarter = ["一", "二", "三", "四"];

export function createSmicReview(
  client: Pick<
    ReturnType<typeof createSmicClient>,
    "review"
  > = createSmicClient(),
  agent?: ReturnType<typeof createResearchAgent>
) {
  const reviewReports = createStep({
    id: "inspect-smic-earnings",
    inputSchema: input,
    outputSchema: output,
    execute: async ({ inputData, abortSignal }) => {
      const { reports, hasMore } = await client.review(
        inputData.latestAccession,
        abortSignal
      );
      if (!reports.length) {
        return {
          findings: [],
          hasMore,
          ...(inputData.followUp && { followUps: [] }),
        };
      }
      const inspect = async (selected: SmicReport[], question: string) => {
        const explicit = matchSmicMetrics(question);
        const metrics =
          explicit.length || !usesOwnerCriteria(question)
            ? explicit
            : matchSmicMetrics(inputData.investmentProfile?.criteria ?? "");
        const scope =
          !explicit.length &&
          usesOwnerCriteria(question) &&
          !hasSmicPeriod(question)
            ? inputData.investmentProfile?.criteria || question
            : question;
        const inspected = await inspectQuestion(selected, question, {
          agent,
          profile: inputData.investmentProfile,
          signal: abortSignal,
          catalog: smicCatalog,
          metrics,
          statement: (report, metric) => smicStatement(report, metric, scope),
          missing:
            "本次公告可核对季度营收、毛利率和产能利用率。尚未找到能核对当前委托的指标，请阅读原文。",
        });
        if (!asksForExplanation(question)) {
          return inspected;
        }
        return inspected.map(({ report, summary }) => ({
          report,
          summary: `${summary}\n${smicExplanation(report, question)}`,
        }));
      };
      const inspected = await inspect(reports, inputData.question);
      const findings = inspected.map(({ report, summary }) => ({
        source: "smic" as const,
        accession: report.accession,
        form: "季度业绩公告" as const,
        filedOn: report.filedOn,
        title: `中芯国际 · ${report.year} 年第${chineseQuarter[report.quarter - 1]}季度业绩公告`,
        url: report.url,
        summary: inputData.latestAccession
          ? summary
          : `首次核对，以最近一期季度业绩公告作为起点。\n${summary}`,
      }));
      const followUp = await inspectFollowUp(
        reports,
        inputData.followUp,
        inspect
      );
      return { findings, hasMore, ...followUp };
    },
  });
  return createWorkflow({
    id: "smic-earnings-review",
    inputSchema: input,
    outputSchema: output,
  })
    .then(reviewReports)
    .commit();
}
