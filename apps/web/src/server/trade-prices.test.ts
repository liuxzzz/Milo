import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  LedgerCsvError,
  parseTradePrices,
  tradePriceBookSchema,
  tradePriceCsv,
  tradePriceHeader,
  tradePricesSchema,
} from "@milo/contracts";
import { GET, PUT } from "../app/api/ledger/trade-prices/route";
import {
  previewPrices,
  priceMessage,
  replacePrices,
  templateFor,
} from "../components/assistant-ui/trade-price-api";

const reload = /重新载入/u;
const conflict = /其他窗口/u;
const notThisMonth = /月份不符/u;
const header = tradePriceHeader.join(",");
const day = "2026-01-07";
const row =
  "2026-01-07,SZ,000001,CNY,2026-01-05,10.20,2026-01-06,11.00,前复权,样例";
const next = "2026-01-08,SZ,000001,CNY,2026-01-06,11,2026-01-07,12,前复权,样例";
const csv = [header, row, next].join("\n");
const empty = { rows: [], revision: null, importedAt: null };

test("price CSV preserves text identifiers and exact closes and rejects cross-row contradictions", async () => {
  const rows = parseTradePrices(csv);
  assert.equal(rows[0]?.symbol, "000001");
  assert.equal(rows[0]?.priorClose, "11.00");
  assert.deepEqual(parseTradePrices(`\uFEFF${tradePriceCsv(rows)}`), rows);
  assert.deepEqual(
    (await previewPrices(new File([csv], "test.csv"))).rows,
    rows
  );
  const keys = [{ date: day, market: "SZ", symbol: "000001" }];
  assert.equal(tradePriceCsv(keys), `${header}\r\n${day},SZ,000001,,,,,,,\r\n`);
  assert.throws(() => parseTradePrices(tradePriceCsv(keys)), LedgerCsvError);
  for (const bad of [
    row,
    next.replace("11,", "11.01,"),
    next.replace("CNY", "HKD"),
  ]) {
    assert.throws(
      () => parseTradePrices([header, row, bad].join("\n")),
      LedgerCsvError
    );
  }
  assert.equal(tradePricesSchema.safeParse([...rows, ...rows]).success, false);
  assert.throws(() => parseTradePrices(csv, day), LedgerCsvError);
  const gap = next.replace("01-06,11", "01-05,10.2");
  assert.throws(
    () => parseTradePrices([header, gap, row].join("\n")),
    LedgerCsvError
  );
  assert.ok(
    !tradePricesSchema.safeParse([
      rows[0],
      ...parseTradePrices([header, gap].join("\n")),
    ]).success
  );
  assert.equal(
    tradePriceBookSchema.safeParse({ ...empty, rows }).success,
    false
  );
});
test("invalid or unsafe price cells never get exported, logged in an error, or written", () => {
  for (const [from, to] of [
    ["000001", "=PRIVATE"],
    ["000001", "a1"],
    ["SZ", "@PRIVATE"],
    ["SZ", "未知"],
    ["CNY", "EUR"],
    ["样例", "+PRIVATE"],
    ["前复权", "未知"],
    ["2026-01-05", "2026-01-04"],
    ["2026-01-06", "2026-01-07"],
    ["10.20", "-20"],
    ["10.20", "0.00"],
    ["10.20", "5e30"],
    ["11.00", ""],
  ] as const) {
    assert.throws(
      () => parseTradePrices([header, row.replace(from, to)].join("\n")),
      (e) => e instanceof LedgerCsvError && !e.message.includes("PRIVATE")
    );
  }
  assert.throws(() =>
    tradePriceCsv([{ date: day, symbol: "=PRIVATE", market: "SZ" }])
  );
  assert.ok(!priceMessage(new Error("PRIVATE")).includes("PRIVATE"));
});
test("only the owner can view and confirm a valid replacement with the expected version", async () => {
  const url = "http://127.0.0.1:3000/api/ledger/trade-prices";
  const put = (body: unknown, origin = "http://127.0.0.1:3000") =>
    PUT(
      new Request(url, {
        method: "PUT",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify(body),
      })
    );
  const data = { csv, expectedRevision: null, confirm: true };
  assert.equal(
    (
      await GET(
        new Request(url, { headers: { origin: "https://example.com" } })
      )
    ).status,
    403
  );
  assert.equal((await GET(new Request(`${url}?month=2026-14`))).status, 400);
  assert.equal((await put(data, "https://example.com")).status, 403);
  assert.equal((await put({ ...data, confirm: false })).status, 400);
  assert.equal((await put({ csv: null, confirm: true })).status, 400);
  const bad = await put({ ...data, csv: csv.replace("样例", "=PRIVATE") });
  assert.equal(bad.status, 400);
  assert.ok(!(await bad.text()).includes("PRIVATE"));
});
test("stale and unverified writes or another month's template require a reload", async (t) => {
  const { signal } = new AbortController();
  const rows = parseTradePrices(csv);
  const saved = {
    revision: randomUUID(),
    importedAt: new Date().toISOString(),
    rows,
  };
  const reply = t.mock.method(globalThis, "fetch", () =>
    Promise.resolve(Response.json(saved))
  );
  assert.deepEqual(await replacePrices(empty, csv, signal), saved);
  await assert.rejects(replacePrices(saved, csv, signal), reload);
  await assert.rejects(replacePrices(empty, null, signal), reload);
  reply.mock.mockImplementation(() =>
    Promise.resolve(new Response(null, { status: 409 }))
  );
  await assert.rejects(replacePrices(saved, null, signal), conflict);
  reply.mock.mockImplementation(() =>
    Promise.resolve(
      Response.json({
        keys: [{ date: day, market: "SZ", symbol: "000001" }],
        skipped: 0,
      })
    )
  );
  await assert.rejects(templateFor("2026-02", signal), notThisMonth);
});
