// Replay a small historical example using the numbers *as printed* in Note 13,
// page F-35, converted from millions of NT dollars. This is a transcription
// for reproducible offline use, not a cached live SEC API response.
import { Mastra } from "@mastra/core/mastra";
import { createFilingReview } from "../workflows/index.js";

const accession = "0001628280-26-025362";
const source =
  "https://www.sec.gov/Archives/edgar/data/1046179/000162828026025362/tsm-20251231.htm";
const filing = {
  accession,
  filedOn: "2026-04-16",
  form: "20-F",
  reportDate: "2025-12-31",
  title: "TSMC · FY2025 · Form 20-F",
  url: source,
};

const filingReview = createFilingReview({
  listFilings: () => Promise.resolve([filing]),
  companyFacts: () =>
    Promise.resolve({
      "ifrs-full": {
        Inventories: {
          units: {
            TWD: [
              { accn: accession, end: "2024-12-31", val: 287_868_800_000 },
              { accn: accession, end: "2025-12-31", val: 288_109_500_000 },
            ],
          },
        },
      },
    }),
});
const runtime = new Mastra({ logger: false, workflows: { filingReview } });
try {
  const run = await runtime.getWorkflow("filingReview").createRun();
  const outcome = await run.start({
    inputData: {
      cik: "0001046179",
      question: "台积电年末库存有下降吗？",
      latestAccession: null,
    },
  });
  if (outcome.status !== "success" || outcome.result.findings.length !== 1) {
    throw new Error("Historical filing replay did not produce a finding");
  }
  const [finding] = outcome.result.findings;
  if (finding) {
    process.stdout.write(
      `公开年报回放 · 台积电 FY2025 · 附注 13，第 F-35 页\n${finding.summary}\n${finding.url}\n`
    );
  }
} finally {
  await runtime.shutdown();
}
