import type { InvestmentPreferences } from "@milo/contracts";
import { z } from "zod";
import { type createResearchAgent, researchEvidence } from "../agents/index.js";
import { usesOwnerCriteria } from "./metric-selector.js";

export const followUpInput = z
  .strictObject({
    question: z.string().trim().min(1).max(1000),
    afterFiledOn: z.iso.date(),
  })
  .nullish();

/** Each question gets its own set of inspected evidence IDs, even when sharing a document. */
export async function inspectQuestion<Report, Metric extends string>(
  reports: Report[],
  question: string,
  options: {
    agent: ReturnType<typeof createResearchAgent> | undefined;
    profile: InvestmentPreferences | null | undefined;
    signal: AbortSignal;
    catalog: { schema: z.ZodType<Metric>; description: string };
    metrics: Metric[];
    statement: (report: Report, metric: Metric) => string;
    missing: string;
  }
) {
  const { agent, profile, signal, catalog, metrics, statement, missing } =
    options;
  const lookup = (selected: Metric[]) =>
    reports.flatMap((report, index) =>
      selected
        .filter((metric) => !metrics.length || metrics.includes(metric))
        .map((metric) => ({
          id: `F${index + 1}-${metric}`,
          statement: statement(report, metric),
        }))
    );
  let evidence: Awaited<ReturnType<typeof researchEvidence>> = [];
  if (agent) {
    try {
      evidence = await researchEvidence(
        agent,
        {
          question,
          investmentProfile: usesOwnerCriteria(question) ? profile : null,
        },
        lookup,
        signal,
        catalog
      );
    } catch {
      signal.throwIfAborted();
    }
  }
  return reports.map((report, index) => {
    const prefix = `F${index + 1}-`;
    const picked = evidence.filter((entry) => entry.id.startsWith(prefix));
    const notes = new Map(
      picked.map(({ id, statement: value }) => [id, value])
    );
    // A local model may read a subset. Always include each explicitly requested metric.
    for (const metric of metrics) {
      if (!notes.has(prefix + metric)) {
        notes.set(prefix + metric, statement(report, metric));
      }
    }
    return {
      report,
      summary: [
        picked.length ? "本机 Agent 已查阅所选披露指标。" : "",
        picked.length && !metrics.length
          ? "以下指标是本机模型选取的间接线索，尚不足以直接回答当前问题。"
          : "",
        notes.size ? [...notes.values()].join("\n") : missing,
      ]
        .filter(Boolean)
        .join("\n"),
    };
  });
}

export async function inspectFollowUp<
  Report extends { accession: string; filedOn: string },
>(
  reports: Report[],
  followUp: z.infer<typeof followUpInput>,
  inspect: (
    reports: Report[],
    question: string
  ) => Promise<{ report: Report; summary: string }[]>
) {
  if (!followUp) {
    return {};
  }
  const later = reports.filter(
    ({ filedOn }) => filedOn > followUp.afterFiledOn
  );
  const inspected = later.length ? await inspect(later, followUp.question) : [];
  return {
    followUps: inspected.map(({ report, summary }) => ({
      accession: report.accession,
      summary,
    })),
  };
}
