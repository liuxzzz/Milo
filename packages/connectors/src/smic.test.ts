import assert from "node:assert/strict";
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
