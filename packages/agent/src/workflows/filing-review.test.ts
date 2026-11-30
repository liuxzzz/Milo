import assert from "node:assert/strict";
import test from "node:test";
import { Mastra } from "@mastra/core/mastra";
import type { SecFiling } from "@milo/connectors/sec";
import {
  createResearchAgent,
  guardedOllamaFetch,
  researchEvidence,
} from "../agents/index.js";
import { explainFiling, secCatalog } from "./filing-metrics.js";
import { createFilingReview, filingsToReview } from "./index.js";
import { selectDefaultMetrics } from "./metric-selector.js";

const amountChange = /增加 20 USD/u;
const otherFilingValue = /980/u;
const missingHistory = /超出/u;
const marginChange = /增加 10 个百分点/u;
const unavailable = /缺少/u;
const readOriginal = /需阅读原文/u;
const cik = "0000000123";
const question = "是否需要调整我的私人存货判断？";
const filing = {
  accession: "0000000123-25-000001",
  filedOn: "2025-03-15",
  form: "20-F",
  reportDate: "2024-12-31",
  title: "Fixture Corp · 20-F",
  url: "https://www.sec.gov/Archives/edgar/data/123/000000012325000001/0000000123-25-000001-index.htm",
} satisfies SecFiling;
const row = (end: string, val: number, start?: string) => ({
  accn: filing.accession,
  end,
  val,
  start,
});
const facts = {
  "ifrs-full": {
    Inventories: {
      units: {
        USD: [
          row("2024-12-31", 120),
          row("2023-12-31", 100),
          { ...row("2025-12-31", 980), accn: "later-filing" },
        ],
      },
    },
    GrossProfit: {
      units: {
        USD: [
          row("2024-12-31", 30, "2024-01-01"),
          row("2023-12-31", 20, "2023-01-01"),
        ],
      },
    },
    Revenue: {
      units: {
        USD: [
          row("2024-12-31", 100, "2024-01-01"),
          row("2023-12-31", 100, "2023-01-01"),
        ],
      },
    },
  },
};

test("a real Mastra workflow selects evidence with a verifiable same-filing comparison", async () => {
  const calls: string[] = [];
  const followUp = { question: "毛利率是否改善？", afterFiledOn: "2025-03-14" };
  const filingReview = createFilingReview({
    listFilings: (issuer) => {
      calls.push(issuer);
      return Promise.resolve([filing]);
    },
    companyFacts: (issuer) => {
      calls.push(issuer);
      return Promise.resolve(facts);
    },
  });
  const mastra = new Mastra({ workflows: { filingReview }, logger: false });
  try {
    const run = await mastra.getWorkflow("filingReview").createRun();
    const outcome = await run.start({
      inputData: { cik, question, latestAccession: null, followUp },
    });
    assert.ok(outcome.status === "success");
    const [evidence] = outcome.result.findings;
    assert.equal(evidence?.url, filing.url);
    assert.match(evidence?.summary ?? "", amountChange);
    assert.doesNotMatch(evidence?.summary ?? "", otherFilingValue);
    assert.doesNotMatch(evidence?.summary ?? "", marginChange);
    assert.deepEqual(
      outcome.result.followUps?.map((item) => item.accession),
      [filing.accession]
    );
    const summary = outcome.result.followUps?.[0]?.summary ?? "";
    assert.match(summary, marginChange);
    assert.doesNotMatch(summary, amountChange);
    assert.deepEqual(calls, [cik, cik]);
    const next = await filingReview.createRun();
    const unchanged = await next.start({
      inputData: { cik, question, latestAccession: filing.accession, followUp },
    });
    assert.ok(unchanged.status === "success");
    assert.deepEqual(unchanged.result.findings, []);
    assert.deepEqual(unchanged.result.followUps, []);
    assert.deepEqual(calls, [cik, cik, cik]);
  } finally {
    await mastra.shutdown();
  }
});

test("SEC follow-ups open facts only for newer filings and identify missing evidence", async () => {
  const cursor = {
    ...filing,
    accession: "0000000123-25-000002",
    filedOn: "2025-02-01",
  };
  const sameDay = {
    ...filing,
    accession: "0000000123-25-000003",
    filedOn: "2025-03-14",
  };
  const earlier = {
    ...filing,
    accession: "0000000123-25-000004",
    filedOn: "2025-03-13",
  };
  let factRequests = 0;
  const wf = createFilingReview({
    listFilings: () => Promise.resolve([filing, sameDay, earlier, cursor]),
    companyFacts: () => {
      factRequests += 1;
      return Promise.resolve(facts);
    },
  });
  const mastra = new Mastra({ workflows: { wf }, logger: false });
  try {
    const run = (followUp: { question: string; afterFiledOn: string } | null) =>
      wf.createRun().then((r) =>
        r.start({
          inputData: {
            cik,
            question: "新任独董是谁？",
            latestAccession: cursor.accession,
            followUp,
          },
        })
      );
    const absent = await run(null);
    assert.ok(absent.status === "success");
    assert.equal(absent.result.followUps, undefined);
    const past = await run({
      question: "只看毛利率",
      afterFiledOn: filing.filedOn,
    });
    assert.ok(past.status === "success");
    assert.equal(past.result.findings.length, 3);
    assert.deepEqual(past.result.followUps, []);
    assert.equal(factRequests, 0);

    const secondary = await run({
      question: "这期毛利率和现金余额是多少？",
      afterFiledOn: sameDay.filedOn,
    });
    assert.ok(secondary.status === "success");
    assert.match(secondary.result.findings.at(-1)?.summary ?? "", readOriginal);
    const answers = secondary.result.followUps;
    assert.deepEqual(
      answers?.map(({ accession }) => accession),
      [filing.accession]
    );
    assert.match(answers?.[0]?.summary ?? "", marginChange);
    assert.match(answers?.[0]?.summary ?? "", unavailable);
    assert.equal(factRequests, 1);

    const unsupported = await run({
      question: "董事会有多少人？",
      afterFiledOn: sameDay.filedOn,
    });
    assert.ok(unsupported.status === "success");
    assert.match(
      unsupported.result.followUps?.[0]?.summary ?? "",
      readOriginal
    );
    assert.equal(factRequests, 1);
  } finally {
    await mastra.shutdown();
  }
});

test("a foreign issuer's latest notice starts alongside its periodic financial baseline", () => {
  const notice = { ...filing, form: "6-K", accession: "0000000123-25-000002" };
  const directory = [notice, filing];
  assert.deepEqual(filingsToReview(directory, null).filings, [filing, notice]);
  assert.deepEqual(filingsToReview(directory, notice.accession).filings, []);
});

test("SEC distinguishes a requested explanation from a measured change in either question", async () => {
  const wf = createFilingReview({
    listFilings: () => Promise.resolve([filing]),
    companyFacts: () => Promise.resolve(facts),
  });
  const mastra = new Mastra({ workflows: { wf }, logger: false });
  const limit = "还需查阅这份申报中管理层的讨论或相关附注";
  try {
    const inspect = async (primary: string, followUp: string) => {
      const result = await (await wf.createRun()).start({
        inputData: {
          cik,
          question: primary,
          latestAccession: null,
          followUp: { question: followUp, afterFiledOn: "2025-03-14" },
        },
      });
      assert.ok(result.status === "success");
      const main = result.result.findings[0]?.summary;
      const extra = result.result.followUps?.[0]?.summary;
      assert.ok(main && extra);
      return [main, extra] as const;
    };
    const [cause, measurement] = await inspect(
      "存货为什么增加？",
      "毛利率是否变化？"
    );
    assert.match(cause, amountChange);
    assert.ok(cause.includes(limit));
    assert.match(measurement, marginChange);
    assert.ok(!measurement.includes(limit));
    const [simple, attribution] = await inspect(
      "Compare inventory balances.",
      "Did revenue growth drive gross margin?"
    );
    assert.ok(!simple.includes(limit));
    assert.match(attribution, marginChange);
    assert.ok(attribution.includes(limit));
  } finally {
    await mastra.shutdown();
  }
});

test("catch-up is chronological, bounded, and warns about an expired cursor", () => {
  const directory = Array.from({ length: 12 }, (_, n) => ({
    ...filing,
    accession: String(12 - n),
  }));
  const batch = filingsToReview(directory, "1");
  assert.deepEqual(
    batch.filings.map(({ accession }) => accession),
    ["2", "3", "4", "5", "6", "7", "8", "9"]
  );
  assert.equal(batch.hasMore, true);
  assert.match(filingsToReview(directory, "old").note, missingHistory);
});

test("gross margin uses matched periods and currency units; unsupported facts stay inconclusive", () => {
  assert.match(explainFiling(["grossMargin"], filing, facts), marginChange);
  assert.match(explainFiling(["grossMargin"], filing, {}), unavailable);
  assert.match(explainFiling([], filing, facts), readOriginal);
});

test("private requests never reach a cloud-enabled or unidentified Ollama server", async () => {
  const seen: string[] = [];
  const request: typeof fetch = (url) => {
    seen.push(String(url));
    return Promise.resolve(Response.json({ cloud: { disabled: false } }));
  };
  const guarded = guardedOllamaFetch(request);
  await assert.rejects(
    guarded("http://127.0.0.1:11434/v1/chat/completions", {
      body: question,
      method: "POST",
    })
  );
  await assert.rejects(
    guarded("https://example.org/chat", { body: question, method: "POST" })
  );
  assert.deepEqual(seen, ["http://127.0.0.1:11434/api/status"]);
});

test("owner criteria guide delegated questions and never override an explicit mandate", () => {
  const investmentProfile = {
    horizon: "5 years",
    criteria: "核对营业收入和存货",
  };
  assert.deepEqual(
    selectDefaultMetrics("按我的投资原则看看这期财报", investmentProfile),
    ["inventory", "revenue"]
  );
  assert.deepEqual(selectDefaultMetrics("只看毛利率", investmentProfile), [
    "grossMargin",
  ]);
});

const localModel = process.env.MILO_TEST_OLLAMA_MODEL;
test("local Ollama performs a real evidence lookup and cites the inspected result", {
  skip: localModel
    ? false
    : "Set MILO_TEST_OLLAMA_MODEL to an installed local tool-capable model.",
}, async () => {
  assert.ok(localModel);
  const agent = createResearchAgent(localModel);
  const inspected: string[] = [];
  const evidence = await researchEvidence(
    agent,
    {
      question:
        "Use reported gross margin to review the issuer's profitability.",
    },
    (metrics) => {
      inspected.push(...metrics);
      return metrics.map((metric) => ({
        id: `F1-${metric}`,
        statement: explainFiling([metric], filing, facts),
      }));
    },
    new AbortController().signal,
    secCatalog
  );
  assert.ok(inspected.includes("grossMargin"));
  assert.ok(
    evidence.some(
      (item) =>
        item.id === "F1-grossMargin" &&
        item.statement.includes("增加 10 个百分点")
    )
  );
});
