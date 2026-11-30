import assert from "node:assert/strict";
import test from "node:test";
import { createSecClient, recentFilings } from "./sec.js";

const cik = "0000000123";
const directory = {
  cik: "123",
  name: "Fixture Company",
  filings: {
    recent: {
      accessionNumber: [
        "0000000123-25-000003",
        "0000000123-25-000002",
        "0000000123-25-000001",
      ],
      filingDate: ["2025-08-01", "2025-07-02", "2025-03-01"],
      form: ["4", "6-K", "20-F/A"],
      reportDate: ["", "2025-06-30", "2024-12-31"],
    },
  },
};

test("SEC connector checks issuer identity and links the official filing index including exhibits", async () => {
  let called = false;
  const client = createSecClient(
    "Milo test maintainer@example.org",
    (url, init) => {
      assert.equal(
        String(url),
        "https://data.sec.gov/submissions/CIK0000000123.json"
      );
      assert.equal(
        new Headers(init?.headers).get("user-agent"),
        "Milo test maintainer@example.org"
      );
      assert.equal(init?.redirect, "error");
      called = true;
      return Promise.resolve(Response.json(directory));
    }
  );
  const filings = await client.listFilings(cik, new AbortController().signal);
  assert.equal(called, true);
  assert.deepEqual(
    filings.map(({ form }) => form),
    ["6-K", "20-F/A"]
  );
  assert.equal(
    filings[0]?.url,
    "https://www.sec.gov/Archives/edgar/data/123/000000012325000002/0000000123-25-000002-index.htm"
  );
  assert.throws(() => recentFilings(directory, "0000000124"));
});

test("SEC network failure cannot become a successful empty review", async () => {
  const client = createSecClient("Milo test maintainer@example.org", () =>
    Promise.resolve(new Response(null, { status: 429 }))
  );
  await assert.rejects(client.listFilings(cik, new AbortController().signal), {
    message: "SEC request failed (HTTP 429)",
  });
  await assert.rejects(
    client.listFilings("../../secrets", new AbortController().signal),
    { message: "Invalid SEC issuer" }
  );
});
