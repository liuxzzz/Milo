import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  csvMaxBytes,
  holdingsCsvHeader,
  LedgerCsvError,
  parseHoldingsCsv,
} from "@milo/contracts";
import { POST } from "../app/api/ledger/csv/route";

const header = holdingsCsvHeader.join(",");
const row = "家庭,000001.SZ,平安银行,20.125,230.17,CNY,210,2026-01-30";
const csv = [header, row].join("\n");

test("sample and UTF-8 holdings preserve symbols, decimals, mixed currencies and missing facts", () => {
  const sample = readFileSync(
    new URL("../../public/holdings-example.csv", import.meta.url),
    "utf8"
  );
  assert.equal(parseHoldingsCsv(sample)[0]?.holdings.length, 5);
  const accounts = parseHoldingsCsv(
    [
      `\uFEFF${header}`,
      "",
      row,
      '家庭,TSM,"台积电,""ADR""",1.000000000000000001,,usd,,2026-01-30',
      "个人,AAPL,,0,0,USD,0,",
    ].join("\r\n")
  );
  assert.equal(accounts.length, 2);
  assert.equal(accounts[0]?.currency, null);
  assert.equal(accounts[0]?.holdings[0]?.symbol, "000001.SZ");
  assert.equal(accounts[0]?.holdings[0]?.costBasis, "210");
  assert.deepEqual(accounts[0]?.holdings[1], {
    symbol: "TSM",
    name: '台积电,"ADR"',
    quantity: "1.000000000000000001",
    marketValue: null,
    currency: "USD",
  });
  assert.equal(accounts[1]?.holdings[0]?.costBasis, "0");
  assert.equal(accounts[1]?.sourceAsOf, null);
});

test("bad or duplicate rows invalidate the whole file without echoing private data", () => {
  const invalid = [
    header,
    csv.replace("市值", "成本"),
    csv.replace("CNY", "元"),
    csv.replace("20.125", "-1"),
    csv.replace("20.125", "NaN"),
    csv.replace("230.17", "1e20"),
    csv.replace("01-30", "02-30"),
    csv.replace("家庭", "家庭\u0000"),
    csv.replace("平安银行", '"拼接\n行"'),
    csv.replace("平安银行", '"遗漏引号'),
    `${csv},`,
    `${csv}\n${row}`,
    `${csv}\n${row.replace("000001.SZ", "ABC").replace("01-30", "01-31")}`,
    csv + " ".repeat(csvMaxBytes),
    header + `\n${row}`.repeat(2001),
  ];
  for (const input of invalid) {
    assert.throws(
      () => parseHoldingsCsv(input),
      (error) =>
        error instanceof LedgerCsvError && !error.message.includes("家庭")
    );
  }
});

test("CSV API rejects unconfirmed, forged, malformed and cross-origin requests before storage", async () => {
  const post = (payload: unknown, origin = "http://localhost:3000") =>
    POST(
      new Request("http://localhost:3000/api/ledger/csv", {
        method: "POST",
        headers: { "Content-Type": "application/json", origin },
        body: JSON.stringify(payload),
      })
    );
  const valid = { csv, expectedImportedAt: null, confirm: true };
  const responses = await Promise.all([
    post({ ...valid, confirm: false }),
    post({ csv, confirm: true }),
    post({ ...valid, owner: "forged" }),
    post({ ...valid, csv: `${csv}\n${row}` }),
    post(valid, "https://example.org"),
  ]);
  assert.deepEqual(
    responses.map((response) => response.status),
    [400, 400, 400, 400, 403]
  );
  for (const response of responses) {
    assert.equal(response.headers.get("cache-control"), "private, no-store");
  }
});
