import assert from "node:assert/strict";
import test from "node:test";
import { readLedgerSnapshot } from "./ledger-data.js";
import { LedgerSourceError } from "./ledger-source.js";

const day = "2026-12-04";
const intraday = "2026-12-04 14:59:59";
const close = "2026-12-04 15:00:00";

async function stockTime(
  directory?: string,
  position?: string,
  transDate?: string
) {
  const [account] = await readLedgerSnapshot((tool, args) => {
    if (tool === "promptAccountSelection") {
      const entry = {
        id: "A",
        name: "模拟账户",
        ...(directory && { lastSyncTime: directory }),
      };
      return Promise.resolve({ fund_key: [entry] });
    }
    assert.equal(tool, "queryStockPosition");
    assert.equal(args.fundKey, "A");
    return Promise.resolve({
      fundKey: "A",
      holdings: [],
      totalAsset: "6500",
      ...(position && { lastSyncTime: position }),
      transDate,
    });
  });
  assert.ok(account);
  return account.sourceAsOf;
}

test("stock sync rejects different Shanghai dates and clocks on opposite sides of the 15:00 close", async () => {
  const conflicts = [
    [intraday, close],
    ["2026-12-04 14:59", "2026-12-04T07:00Z"],
    ["2026-12-04T06:59:59Z", "2026-12-04T15:30:00+0800"],
    ["2026-12-03 15:30:00", close],
    ["20261203", day],
    [day, "2026-12-04T16:00:00Z"],
  ] as const;
  const mismatch = (a: string, b: string) =>
    assert.rejects(
      stockTime(a, b),
      (error: unknown) =>
        error instanceof LedgerSourceError && error.reason === "period_mismatch"
    );
  await Promise.all(
    conflicts.flatMap(([a, b]) => [mismatch(a, b), mismatch(b, a)])
  );
});

test("a date alone never turns a known intraday stock position into a closing balance", async () => {
  const cases = [
    [day, intraday],
    ["20261204", "2026-12-04T06:59:59Z"],
    ["2026/12/04", close],
    [day, "2026-12-03T16:00:00Z"],
  ] as const;
  await Promise.all(
    cases.map(async ([date, clock]) => {
      assert.equal(await stockTime(date, clock), clock);
      assert.equal(await stockTime(clock, date), clock);
    })
  );
});

test("missing stock clocks do not invent a time or discard the sole source", async () => {
  assert.equal(await stockTime(), null);
  assert.equal(await stockTime(day), day);
  assert.equal(await stockTime(intraday), intraday);
  assert.equal(await stockTime(undefined, close), close);
  assert.equal(await stockTime(undefined, day), day);
  assert.equal(await stockTime(undefined, undefined, day), day);
  assert.equal(await stockTime(close, undefined, "2026-12-03"), close);
});

test("the later explicit time must still pass the import cutoff, regardless of response order", async () => {
  const later = "2026-12-04T07:00:01Z";
  assert.equal(await stockTime(close, later), later);
  assert.equal(await stockTime(later, close), later);
  assert.equal(await stockTime("2026-12-04 14:30", intraday), intraday);
});

test("an unreadable second clock cannot promote a date, clock or transDate to closing evidence", async () => {
  const invalid = ["unknown", "2026-02-31", "2026-12-04T25:00:00Z"];
  await Promise.all(
    invalid.map(async (stamp) => {
      assert.equal(await stockTime(stamp, close, day), null);
      assert.equal(await stockTime(day, stamp, day), null);
    })
  );
});

test("manual and margin stock accounts check both clocks even when no shares remain", async () => {
  await Promise.all(
    ["manual_id", "rzrq_fund_key"].map((group) =>
      assert.rejects(
        readLedgerSnapshot((tool) =>
          Promise.resolve(
            tool === "promptAccountSelection"
              ? {
                  [group]: [{ id: "A", name: "模拟账户", lastSyncTime: close }],
                }
              : { holdings: [], lastSyncTime: intraday }
          )
        ),
        (error: unknown) =>
          error instanceof LedgerSourceError &&
          error.reason === "period_mismatch"
      )
    )
  );
});

test("fund accounts keep their directory date even if the fund response has an earlier date", async () => {
  const [fund] = await readLedgerSnapshot((tool) =>
    Promise.resolve(
      tool === "promptAccountSelection"
        ? { cust_id: [{ id: "F", name: "模拟基金", lastSyncTime: day }] }
        : { account: { lastSyncTime: "2026-12-03" }, funds: [] }
    )
  );
  assert.equal(fund?.sourceAsOf, day);
});

test("matching Shanghai dates allow equivalent offsets and different seconds within one trading phase", async () => {
  const compatible = [
    [day, "20261204"],
    [close, "2026-12-04 15:00:01"],
    [intraday, "2026-12-04 14:30:00"],
    [close, "2026-12-04T07:00:00Z"],
    [close, "2026-12-04T15:00:00+08:00"],
    [close, "2026-12-03T23:00:00-0800"],
  ] as const;
  await Promise.all(
    compatible.map(async ([a, b]) => {
      const source = await stockTime(a, b);
      assert.ok(source === a || source === b);
    })
  );
});
