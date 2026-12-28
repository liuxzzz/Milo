import assert from "node:assert/strict";
import test from "node:test";
import { LedgerConnectionError } from "@milo/connectors/ledger";
import { inspectCoverage } from "../../scripts/ledger-coverage.js";

const failurePrivate = /private|跨页|申购/u;
const sample = {
  stockAccounts: 2,
  stockMultiPageAccounts: 0,
  fundAccounts: 1,
  fundAccountsWithRecords: 0,
  subscriptions: 0,
  redemptions: 0,
  pageReplay: "matched" as const,
};
const args = ["2025-12", "--check-pages"];
const privateToken = "private-test-token";
test("one explicit month is required before reading authorization and invoking the provider", async () => {
  let calls = 0;
  const fail = () => {
    calls += 1;
    return Promise.reject(new Error("unexpected external request"));
  };
  const invalid = await Promise.all(
    [
      [],
      ["2026-13"],
      ["2099-01"],
      ["2025-01", "2025-02"],
      [...args, "extra"],
      ["2025-12", "--months"],
    ].map((input) => inspectCoverage(input, undefined, fail, fail))
  );
  assert.ok(invalid.every((out) => !out.ok && out.message.includes("用法")));
  assert.equal(calls, 0);
  const result = await inspectCoverage(
    args,
    " ",
    () => Promise.resolve(privateToken),
    (token, month, _now, replay) => {
      assert.equal(token, privateToken);
      assert.equal(month, args[0]);
      assert.equal(replay, true);
      return Promise.resolve({
        ...sample,
        accountName: privateToken,
        stockCode: "private-name",
      });
    }
  );
  assert.equal(result.ok, true);
  assert.ok(result.message.includes("跨页 0 个"));
  assert.ok(result.message.includes("有确认记录 0 个"));
  assert.ok(result.message.includes("逐笔一致"));
  assert.ok(!result.message.includes("private"));
});
test("coverage failures omit credentials, transport details and partial counts", async () => {
  const fail = () => Promise.reject(new Error(privateToken));
  const results = await Promise.all([
    inspectCoverage(args, undefined, () => Promise.resolve(null), fail),
    inspectCoverage(args, privateToken, fail, () =>
      Promise.reject(new LedgerConnectionError(true))
    ),
    inspectCoverage(args, privateToken, fail, () =>
      Promise.reject(new LedgerConnectionError(false, "timeout"))
    ),
    inspectCoverage(args, privateToken, fail, fail),
    inspectCoverage(args, undefined, fail, fail),
  ]);
  assert.deepEqual(results[0], results[1]);
  assert.ok(results[2]?.message.includes("timeout"));
  for (const r of results) {
    assert.equal(r.ok, false);
    assert.doesNotMatch(r.message, failurePrivate);
  }
});
