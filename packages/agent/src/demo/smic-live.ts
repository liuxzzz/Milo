import { Mastra } from "@mastra/core/mastra";
import { createSmicReview } from "../workflows/smic.js";

const question =
  process.argv.slice(2).join(" ").trim() ||
  "中芯国际最新季度的毛利率、产能利用率与上季度相比怎么样？";
const smicReview = createSmicReview();
const mastra = new Mastra({ workflows: { smicReview }, logger: false });
try {
  const run = await mastra.getWorkflow("smicReview").createRun();
  const outcome = await run.start({
    inputData: {
      source: "smic",
      issuerId: "688981",
      question,
      latestAccession: null,
    },
  });
  if (outcome.status !== "success" || !outcome.result.findings.length) {
    throw new Error(
      "Could not verify an SMIC filing from the official investor site."
    );
  }
  for (const finding of outcome.result.findings) {
    process.stdout.write(
      `${finding.filedOn} · ${finding.title}\n${finding.summary}\n${finding.url}\n`
    );
  }
} finally {
  await mastra.shutdown();
}
