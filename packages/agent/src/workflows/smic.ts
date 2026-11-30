import { createStep, createWorkflow } from "@mastra/core/workflows";
import { createSmicClient, type SmicReport } from "@milo/connectors/smic";
import {
  filingFollowUpSchema,
  investmentPreferencesSchema,
  smicFilingEvidenceSchema,
} from "@milo/contracts";
import { unsupportedSmicMetrics } from "@milo/domain";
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
  type SmicMetric,
  smicCatalog,
  smicMovements,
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

const earningsMeasures = [
  ["revenue", "营收"],
  ["netProfit", "合并净利润"],
  ["operatingCashFlow", "经营活动现金流量净额"],
] as const;
const directionText = { up: "上升", down: "下降", flat: "持平" } as const;

function summarizeEarnings(
  report: SmicReport,
  metrics: SmicMetric[],
  scope: string
) {
  const measures = earningsMeasures
    .filter(([metric]) => metrics.includes(metric))
    .map(([metric, label]) => ({
      label,
      changes: smicMovements(report, metric, scope),
    }));
  if (measures.length < 2) {
    return [];
  }
  return (["quarter", "year"] as const).flatMap((basis) => {
    const observations = measures.flatMap(({ label, changes }) => {
      const change = changes.find((entry) => entry.basis === basis);
      return change ? [label + directionText[change.direction]] : [];
    });
    if (observations.length !== measures.length) {
      return [];
    }
    return [
      `与${basis === "quarter" ? "上季" : "去年同期"}相比，${observations.join("，")}。`,
    ];
  });
}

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
        const explicitGaps = unsupportedSmicMetrics(question);
        const criteria = inputData.investmentProfile?.criteria ?? "";
        const delegate =
          !(explicit.length || explicitGaps.length) &&
          usesOwnerCriteria(question) &&
          criteria.length > 0;
        const metrics = delegate ? matchSmicMetrics(criteria) : explicit;
        const gaps = delegate ? unsupportedSmicMetrics(criteria) : explicitGaps;
        const scope =
          delegate && !hasSmicPeriod(question) ? criteria : question;
        const inspected = await inspectQuestion(selected, question, {
          agent: !metrics.length && gaps.length ? undefined : agent,
          profile: inputData.investmentProfile,
          signal: abortSignal,
          catalog: smicCatalog,
          metrics,
          statement: (report, metric) => smicStatement(report, metric, scope),
          missing: gaps.length
            ? ""
            : "尚未找到能直接回答当前委托的指标，请核对公告原文。",
        });
        return inspected.map(({ report, summary }) => ({
          report,
          summary: [
            ...summarizeEarnings(report, metrics, scope),
            summary,
            gaps.length ? `本次未核对${gaps.join("、")}，请查阅公告原文。` : "",
            asksForExplanation(question)
              ? smicExplanation(report, question)
              : "",
          ]
            .filter(Boolean)
            .join("\n"),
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
