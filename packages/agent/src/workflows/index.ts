import { createStep, createWorkflow } from "@mastra/core/workflows";
import { createSecClient, type SecFiling } from "@milo/connectors/sec";
import {
  filingEvidenceSchema,
  investmentPreferencesSchema,
} from "@milo/contracts";
import { z } from "zod";
import { type createResearchAgent, researchEvidence } from "../agents/index.js";
import { explainFiling, secCatalog } from "./filing-metrics.js";
import { selectDefaultMetrics, usesOwnerCriteria } from "./metric-selector.js";
import { createSmicReview } from "./smic.js";

const reviewInput = z.object({
  cik: z.string().regex(/^\d{10}$/u),
  question: z.string().min(1).max(2000),
  latestAccession: z.string().nullable(),
  investmentProfile: investmentPreferencesSchema.nullish(),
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
        return { findings: [], hasMore: false };
      }
      const metrics = selectDefaultMetrics(
        inputData.question,
        inputData.investmentProfile
      );
      const facts =
        metrics.length || agent
          ? await client.companyFacts(cik, abortSignal)
          : {};
      const lookup = (selected: typeof metrics) =>
        filings.flatMap((filing, index) =>
          selected
            .filter((metric) => !metrics.length || metrics.includes(metric))
            .map((metric) => ({
              id: `F${index + 1}-${metric}`,
              statement: explainFiling([metric], filing, facts),
            }))
        );
      let evidence: Awaited<ReturnType<typeof researchEvidence>> = [];
      if (agent) {
        try {
          evidence = await researchEvidence(
            agent,
            {
              question: inputData.question,
              investmentProfile: usesOwnerCriteria(inputData.question)
                ? inputData.investmentProfile
                : null,
            },
            lookup,
            abortSignal,
            secCatalog
          );
        } catch {
          abortSignal.throwIfAborted();
        }
      }
      const findings = filings.map((filing, index) => {
        const prefix = `F${index + 1}-`;
        const picked = evidence.filter((entry) => entry.id.startsWith(prefix));
        // Explicit indicators must all be covered even when the model only
        // opens a subset of them. Preserve the user-selected scope.
        const selected = new Map(
          picked.map((item) => [item.id, item.statement])
        );
        for (const metric of metrics) {
          const id = prefix + metric;
          if (!selected.has(id)) {
            selected.set(id, explainFiling([metric], filing, facts));
          }
        }
        const summary = selected.size
          ? Array.from(selected.values()).join("\n")
          : explainFiling([], filing, facts);
        return {
          accession: filing.accession,
          filedOn: filing.filedOn,
          form: filing.form,
          title: filing.title,
          url: filing.url,
          summary: [
            note,
            picked.length ? "本机 Agent 已查阅所选披露指标。" : "",
            summary,
          ]
            .filter(Boolean)
            .join("\n"),
        };
      });
      return { findings, hasMore };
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
