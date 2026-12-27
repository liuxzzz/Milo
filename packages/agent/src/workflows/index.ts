import { createStep, createWorkflow } from "@mastra/core/workflows";
import { createSecClient, type SecFiling } from "@milo/connectors/sec";
import {
  filingEvidenceSchema,
  filingFollowUpSchema,
  investmentPreferencesSchema,
  watchMetricSchema,
} from "@milo/contracts";
import { z } from "zod";
import type { createResearchAgent } from "../agents/index.js";
import {
  asksForExplanation,
  followUpInput,
  inspectFollowUp,
  inspectQuestion,
} from "./disclosure-question.js";
import {
  explainFiling,
  noSecMetric,
  secCatalog,
  secWatch,
} from "./filing-metrics.js";
import { selectSecReview } from "./metric-selector.js";
import { createSmicReview } from "./smic.js";

const reviewInput = z.object({
  cik: z.string().regex(/^\d{10}$/u),
  question: z.string().min(1).max(2000),
  latestAccession: z.string().nullable(),
  investmentProfile: investmentPreferencesSchema.nullish(),
  followUp: followUpInput,
  watchMetric: watchMetricSchema.optional(),
});
const filingSchema = filingEvidenceSchema
  .omit({ summary: true })
  .extend({ reportDate: z.string() });
const selectionSchema = reviewInput.extend({
  filings: z.array(filingSchema),
  note: z.string(),
  hasMore: z.boolean(),
});
const reviewOutput = z.object({
  findings: z.array(filingEvidenceSchema),
  followUps: z.array(filingFollowUpSchema).optional(),
  hasMore: z.boolean(),
});
export type FilingReviewInput = z.infer<typeof reviewInput>;

export function filingsToReview(filings: SecFiling[], cursor: string | null) {
  if (!cursor) {
    const [latest] = filings;
    // Foreign issuers also use 6-K for notices with no financial statements.
    // Give a new mandate its latest periodic report as a dated baseline.
    const periodic = filings.find((item) => !item.form.startsWith("6-K"));
    if (latest && periodic && latest.accession !== periodic.accession) {
      return {
        filings: [periodic, latest],
        hasMore: false,
        note: "首次核对，分别查阅最近一期定期报告和最新披露。",
      };
    }
    return {
      filings: filings.slice(0, 1),
      hasMore: false,
      note: "首次核对，以最近一次披露作为跟踪起点。",
    };
  }
  const index = filings.findIndex((filing) => filing.accession === cursor);
  if (index < 0) {
    if (!filings.length) {
      throw new Error("Missing previous filing in SEC directory");
    }
    // SEC's recent directory can roll over. Make the coverage gap explicit.
    return {
      filings: filings.slice(0, 1),
      hasMore: false,
      note: "上一次披露已超出当前 SEC 目录覆盖范围，中间记录待核对。以本次披露重新开始跟踪。",
    };
  }
  return {
    filings: filings.slice(Math.max(0, index - 8), index).reverse(),
    hasMore: index > 8,
    note: "",
  };
}

export function createFilingReview(
  client: ReturnType<typeof createSecClient> | undefined,
  agent?: ReturnType<typeof createResearchAgent>
) {
  const findFilings = createStep({
    id: "find-issuer-filings",
    inputSchema: reviewInput,
    outputSchema: selectionSchema,
    execute: async ({ inputData, abortSignal }) => {
      if (!client) {
        throw new Error("SEC contact is required");
      }
      const filings = await client.listFilings(inputData.cik, abortSignal);
      return {
        ...inputData,
        ...filingsToReview(filings, inputData.latestAccession),
      };
    },
  });
  const reviewFilings = createStep({
    id: "review-filing-evidence",
    inputSchema: selectionSchema,
    outputSchema: reviewOutput,
    execute: async ({ inputData, abortSignal }) => {
      const { filings, note, cik, hasMore } = inputData;
      if (!(filings.length && client)) {
        return {
          findings: [],
          hasMore: false,
          ...(inputData.followUp && { followUps: [] }),
        };
      }
      let companyFacts: ReturnType<typeof client.companyFacts> | undefined;
      const inspect = async (reports: SecFiling[], question: string) => {
        const { metrics, scopeFor, direct, allowModel } = selectSecReview(
          question,
          inputData.investmentProfile
        );
        const researcher = allowModel ? agent : undefined;
        if (metrics.length || researcher || inputData.watchMetric) {
          companyFacts ??= client.companyFacts(cik, abortSignal);
        }
        const facts = (await companyFacts) ?? {};
        const inspected = await inspectQuestion(reports, question, {
          agent: researcher,
          profile: inputData.investmentProfile,
          signal: abortSignal,
          catalog: secCatalog,
          metrics,
          statement: (filing, metric) =>
            explainFiling([metric], filing, facts, scopeFor(metric)),
          missing: noSecMetric,
        });
        if (!asksForExplanation(direct)) {
          return inspected;
        }
        return inspected.map(({ report, summary }) => ({
          report,
          summary: `${summary}\n本次核对仅使用 SEC 申报目录和结构化财务数据。要确认变动原因，还需查阅这份申报中管理层的讨论或相关附注。`,
        }));
      };
      const inspected = await inspect(filings, inputData.question);
      const facts = (await companyFacts) ?? {};
      const findings = inspected.map(({ report, summary }) => ({
        ...(inputData.watchMetric && {
          watch: secWatch(inputData.watchMetric, report, facts),
        }),
        accession: report.accession,
        filedOn: report.filedOn,
        form: report.form,
        title: report.title,
        url: report.url,
        summary: [note, summary].filter(Boolean).join("\n"),
      }));
      const followUp = await inspectFollowUp(
        filings,
        inputData.followUp,
        inspect
      );
      return { findings, hasMore, ...followUp };
    },
  });
  return createWorkflow({
    id: "filing-review",
    inputSchema: reviewInput,
    outputSchema: reviewOutput,
  })
    .then(findFilings)
    .then(reviewFilings)
    .commit();
}

export interface FilingReviewOptions {
  model?: string;
  userAgent?: string;
}
export function createWorkflows(
  options?: FilingReviewOptions,
  agent?: ReturnType<typeof createResearchAgent>
) {
  const client = options?.userAgent
    ? createSecClient(options.userAgent)
    : undefined;
  return {
    filingReview: createFilingReview(client, agent),
    smicReview: createSmicReview(undefined, agent),
  };
}
