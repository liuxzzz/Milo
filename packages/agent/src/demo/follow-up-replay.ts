import { Mastra } from "@mastra/core/mastra";
import { createSmicClient } from "@milo/connectors/smic";
import { createSmicReview, type SmicReviewInput } from "../workflows/smic.js";

// Fix the reporting periods so visitors can replay two actual disclosures
// without waiting for the next quarter or writing to an owner's workspace.
const archive = createSmicClient();
const smicReview = createSmicReview({
  findQuarter: archive.findQuarter,
  async review(cursor, signal) {
    const report = await archive.readQuarter(2026, cursor ? 3 : 2, signal);
    return { reports: [report], hasMore: false };
  },
});
const runtime = new Mastra({ workflows: { smicReview }, logger: false });

async function review(inputData: SmicReviewInput) {
  const run = await runtime.getWorkflow("smicReview").createRun();
  const outcome = await run.start({ inputData });
  if (outcome.status !== "success" || outcome.result.findings.length !== 1) {
    throw new Error(
      "Could not read the quarterly release from the issuer archive"
    );
  }
  const [filing] = outcome.result.findings;
  if (!filing) {
    throw new Error("No evidence available for the requested quarter");
  }
  return { filing, followUps: outcome.result.followUps ?? [] };
}

try {
  const mandate = {
    source: "smic",
    issuerId: "688981",
    question: "毛利率与上季度相比怎么变了？",
  } as const;
  const earlier = await review({ ...mandate, latestAccession: null });
  const question =
    process.argv.slice(2).join(" ").trim() || "产能利用率是否也有变化？";
  const later = await review({
    ...mandate,
    latestAccession: earlier.filing.accession,
    followUp: {
      question,
      afterFiledOn: earlier.filing.filedOn,
      evidence: { summary: earlier.filing.summary },
    },
  });
  const followUp = later.followUps.find(
    (item) => item.accession === later.filing.accession
  );
  if (!followUp) {
    throw new Error("No follow-up returned for the later release");
  }
  process.stdout.write(
    [
      "历史财报回放 · 中芯国际 2026 年第二、三季度",
      `原委托　${mandate.question}`,
      `${earlier.filing.filedOn}　${earlier.filing.summary}`,
      earlier.filing.url,
      `本人判断（示例）　证据不足。后续披露请一并核对：${question}`,
      `${later.filing.filedOn}　${later.filing.summary}`,
      `复查结果　${followUp.summary}`,
      later.filing.url,
      "",
    ].join("\n")
  );
} finally {
  await runtime.shutdown();
}
