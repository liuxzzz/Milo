import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createSmicClient, smicDirectory } from "./smic.js";

const link = "https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf";
const page = (url: string) => `<section id="page_slide_0"><table>
  <tr><td class="td_title">2026 Third Quarter</td></tr>
  <tr><td class="financial"><a href="https://unrelated.example/webcast">Webcast</a>
  <a href="${url} ">Earnings Release</a></td></tr></table></section>
  <section id="page_slide_1"><a href="https://unrelated.example/report.pdf">Earnings Release</a></section>`;

test("SMIC directory uses only a quarter's earnings release link on the issuer's CDN", () => {
  assert.deepEqual(smicDirectory(page(link)), [
    { year: 2026, quarter: 3, url: link },
  ]);
  for (const bad of [
    "https://other.example/uploads/er.pdf",
    "https://smic.cdn.shwebspace.com/login",
    "https://smic.cdn.shwebspace.com/uploads/er.pdf?to=other",
  ]) {
    assert.throws(() => smicDirectory(page(bad)));
  }
  assert.throws(() => smicDirectory("<div>Proxy error</div>"));
});
test("the SMIC connector never advances a cursor on source or document errors", async () => {
  const client = createSmicClient((input) =>
    Promise.resolve(
      String(input) === link
        ? new Response("Error", { status: 200 })
        : new Response(page(link))
    )
  );
  await assert.rejects(client.review(null, new AbortController().signal), {
    message: "SMIC release is not a PDF document",
  });
  await assert.rejects(client.review("bad", new AbortController().signal), {
    message: "Invalid SMIC publication cursor",
  });
});

test("an intervening missing quarter stops catch-up before downloading later filings", async () => {
  const gap = page(link).replace(
    '<tr><td class="td_title">2026 Third Quarter',
    '<tr><td class="td_title">2026 First Quarter</td></tr><tr><td class="financial"><a href="' +
      link +
      '">Earnings Release</a></td></tr><tr><td class="td_title">2026 Third Quarter'
  );
  const urls: string[] = [];
  const client = createSmicClient((url) => {
    urls.push(String(url));
    return Promise.resolve(new Response(gap));
  });
  await assert.rejects(
    client.review("smic-2026q1-0000000000000000", new AbortController().signal),
    { message: "Intervening SMIC quarter missing from official directory" }
  );
  assert.deepEqual(urls, [
    "https://www.smics.com/en/site/company_financialSummary",
  ]);
});

test("an absent comparison quarter is distinct from a failed or misdirected archive lookup", async () => {
  const { signal } = new AbortController();
  const archiveUrl =
    "https://www.smics.com/en/site/company_financialSummary?year=2025";
  const official = page(link).replace("2026", "2025");
  const urls: string[] = [];
  const client = createSmicClient((url) => {
    urls.push(String(url));
    return Promise.resolve(new Response(official));
  });
  assert.equal(await client.findQuarter(2025, 2, signal), null);
  await assert.rejects(client.readQuarter(2025, 2, signal), {
    message: "Requested SMIC quarter is missing from the official archive",
  });
  assert.deepEqual(urls, [archiveUrl, archiveUrl]);
  await Promise.all(
    [
      new Response(null, { status: 503 }),
      new Response(page(link)),
      new Response('<section id="page_slide_0"></section>'),
      new Response(
        page("https://unrelated.example/ER_EN.pdf").replace("2026", "2025")
      ),
    ].map((response) => {
      const failed = createSmicClient(() => Promise.resolve(response));
      return assert.rejects(failed.findQuarter(2025, 3, signal));
    })
  );
  const invalidPdf = createSmicClient((url) =>
    Promise.resolve(
      new Response(String(url) === archiveUrl ? official : "invalid PDF")
    )
  );
  await assert.rejects(invalidPdf.findQuarter(2025, 3, signal), {
    message: "SMIC release is not a PDF document",
  });
});

test("an official PDF GET retries a pre-TLS reset within its original deadline", async () => {
  const bytes = "%PDF-1.7 previously verified fixture bytes";
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  const cursor = `smic-2026q3-${hash}`;
  const attempts: RequestInit[] = [];
  const client = createSmicClient((input, options) => {
    if (String(input) !== link) {
      return Promise.resolve(new Response(page(link)));
    }
    assert.ok(options);
    attempts.push(options);
    if (attempts.length === 1) {
      const socket = Object.assign(new Error("TLS handshake interrupted"), {
        code: "ECONNRESET",
      });
      throw new TypeError("fetch failed", { cause: socket });
    }
    return Promise.resolve(new Response(bytes));
  });
  assert.deepEqual(await client.review(cursor, new AbortController().signal), {
    reports: [],
    hasMore: false,
  });
  assert.equal(attempts.length, 2);
  assert.ok(attempts[0]?.signal);
  assert.equal(attempts[0]?.signal, attempts[1]?.signal);
  assert.ok(attempts.every((options) => options.redirect === "error"));
});

test("cancelled retries, certificate errors and invalid documents do not issue further GETs", async () => {
  await Promise.all(
    (["cancel", "certificate", "bad-pdf"] as const).map(async (kind) => {
      const controller = new AbortController();
      let attempts = 0;
      const client = createSmicClient((input) => {
        if (String(input) !== link) {
          return Promise.resolve(new Response(page(link)));
        }
        attempts += 1;
        if (kind === "bad-pdf") {
          return Promise.resolve(new Response("<html>Not a PDF</html>"));
        }
        const code = kind === "cancel" ? "ECONNRESET" : "CERT_HAS_EXPIRED";
        if (kind === "cancel") {
          setImmediate(() => controller.abort());
        }
        throw new TypeError("fetch failed", {
          cause: Object.assign(new Error("Connection failed"), { code }),
        });
      });
      await assert.rejects(client.review(null, controller.signal));
      assert.equal(attempts, 1, kind);
    })
  );
});
