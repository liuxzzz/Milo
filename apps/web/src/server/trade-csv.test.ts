import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  clearTradesSchema,
  LedgerCsvError,
  parseTradeCsv,
  replaceTradesSchema,
  tradeCsvHeader,
  tradeJournalSchema,
} from "@milo/contracts";
import { DELETE, GET, POST } from "../app/api/trades/route";

const header = tradeCsvHeader.join(",");
const buy = "T1,2026-06-01,private,TSM,台积电,USD,买入,1,223.01,0.03,";

test("a cleared journal retains a version for the next confirmed import", () => {
  const revision = randomUUID();
  const journal = tradeJournalSchema.parse({
    revision,
    importedAt: null,
    entries: [],
  });
  const upload = replaceTradesSchema.parse({
    csv: [header, buy].join("\n"),
    expectedRevision: journal.revision,
    confirm: true,
  });
  assert.equal(upload.expectedRevision, revision);
  assert.throws(() => parseTradeCsv(header), LedgerCsvError);
  assert.equal(
    clearTradesSchema.safeParse({ expectedRevision: revision, confirm: false })
      .success,
    false
  );
  assert.equal(
    clearTradesSchema.safeParse({ expectedRevision: null, confirm: true })
      .success,
    false
  );
});

test("trade CSV validates sides and quantities and reports only row locations", () => {
  for (const invalid of [
    buy.replace("买入", "转出"),
    buy.replace("买入", "估值"),
    buy.replace("买入,1", "卖出,0"),
    buy.replace("223.01", "1e3"),
    buy.replace("06-01", "04-31"),
    buy.replace("TSM", ""),
    `${buy}\n${buy}`,
    `${buy}\n${buy.replace("T1", "T2").replace("06-01", "05-01")}`,
  ]) {
    assert.throws(
      () => parseTradeCsv([header, invalid].join("\n")),
      (error) =>
        error instanceof LedgerCsvError && !error.message.includes("private")
    );
  }
  assert.equal(
    parseTradeCsv([header, `${buy}"带逗号,的备注"`].join("\r\n"))[0]?.note,
    "带逗号,的备注"
  );
});
test("cross-origin reads and writes never reach the trade journal", async () => {
  for (const [method, handler] of [
    ["GET", GET],
    ["DELETE", DELETE],
    ["POST", POST],
  ] as const) {
    // biome-ignore lint/performance/noAwaitInLoops: Check each route with its own HTTP method.
    const response = await handler(
      new Request("http://127.0.0.1/api/trades", {
        method,
        headers: { origin: "https://outside.invalid" },
      })
    );
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
  }
});
