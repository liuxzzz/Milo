import assert from "node:assert/strict";
import test from "node:test";
import type { StoredFilingEvidence } from "@milo/contracts";
import { filingCitations } from "../components/filing-citations";

const current = "https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf";
const archive = "https://smic.cdn.shwebspace.com/uploads/6915b489/ER_EN.pdf";
const archivedId = "smic-2025q3-cb942330012a8dc4";
const filing: StoredFilingEvidence = {
  source: "smic",
  accession: "smic-2026q3-0123456789abcdef",
  title: "中芯国际 2026 年第三季度",
  form: "季度业绩公告",
  filedOn: "2026-11-18",
  url: current,
  summary: "季度业绩",
};
const historical = `去年同期原文：[3Q25 现金流量表，第 8 页](${archive}#page=8 "${archivedId}")`;

test("current and prior-year page citations retain their own PDFs, labels and archive identity", () => {
  const text = `来源：公告第 7 页。\n${historical}\n再看公告第 4 页。`;
  const parts = filingCitations(text, filing);
  const links = parts.filter((part) => typeof part !== "string");
  assert.deepEqual(
    links.map(({ href, label, archivedAccession }) => [
      href,
      label,
      archivedAccession,
    ]),
    [
      [`${current}#page=7`, "公告第 7 页", undefined],
      [`${archive}#page=8`, "3Q25 现金流量表，第 8 页", archivedId],
      [`${current}#page=4`, "公告第 4 页", undefined],
    ]
  );
  assert.equal(
    parts
      .map((part) => (typeof part === "string" ? part : part.label))
      .join(""),
    "来源：公告第 7 页。\n去年同期原文：3Q25 现金流量表，第 8 页\n再看公告第 4 页。"
  );
});

test("unverifiable historical markers remain completely literal", () => {
  for (const text of [
    historical.replace("3Q25", "2Q25"),
    historical.replace("smic-2025q3", "smic-2024q3"),
    historical.replace("cb942330012a8dc4", "not-a-hash"),
    historical.replace("#page=8", "#page=7"),
    historical.replace("ER_EN.pdf#", "ER_EN.pdf?tracking=1#"),
    historical.replace(
      "smic.cdn.shwebspace.com",
      "smic.cdn.shwebspace.com.example.org"
    ),
    historical.replace("https://smic.", "https://guest@smic."),
    historical.replace("/uploads/", "/unverified/"),
    historical.replace(archive, current.replace("ER_EN", "%45R_EN")),
    historical.replace("，第 8 页", "，公告第 8 页"),
    `${historical} other text`,
    `[公告第 8 页](${archive})`,
  ]) {
    assert.deepEqual(filingCitations(text, filing), [text]);
  }
  assert.deepEqual(
    filingCitations(historical, {
      ...filing,
      accession: "smic-2026q4-0123456789abcdef",
    }),
    [historical]
  );
  const sec: StoredFilingEvidence = {
    accession: "0001628280-26-025362",
    form: "20-F",
    url: "https://www.sec.gov/Archives/edgar/data/1046179/report.htm",
    filedOn: filing.filedOn,
    title: "SEC filing",
    summary: historical,
  };
  assert.deepEqual(filingCitations(historical, sec), [historical]);
});
