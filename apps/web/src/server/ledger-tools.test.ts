import assert from "node:assert/strict";
import test from "node:test";
import { LedgerConnectionError } from "@milo/connectors/ledger";
import { inspectLedgerTools } from "../../scripts/ledger-tools.js";

const privateDetails = /private|token|path/u;

test("ledger tools prefer the Web token override and print only parameter metadata", async () => {
  const result = await inspectLedgerTools(
    "  test-override  ",
    () => assert.fail("OAuth should not be read"),
    (token) => {
      assert.equal(token, "test-override");
      return Promise.resolve([
        {
          name: "queryStockPosition",
          description: "private description",
          parameters: [
            {
              name: "account",
              type: "string",
              required: true,
              default: token,
              examples: ["private account"],
            },
          ],
        },
      ]);
    }
  );
  assert.ok(result.ok);
  assert.deepEqual(JSON.parse(result.message), [
    {
      name: "queryStockPosition",
      parameters: [{ name: "account", type: "string", required: true }],
    },
  ]);
});

test("ledger tools use existing OAuth when the override is blank", async () => {
  const result = await inspectLedgerTools(
    " ",
    () => Promise.resolve("test-oauth"),
    (token) => {
      assert.equal(token, "test-oauth");
      return Promise.resolve([]);
    }
  );
  assert.deepEqual(result, { ok: true, message: "[]" });
});

test("missing or rejected credentials request reconnection without exposing details", async () => {
  const missing = await inspectLedgerTools(
    undefined,
    () => Promise.resolve(null),
    () => assert.fail("missing credentials must stop discovery")
  );
  assert.equal(missing.ok, false);
  assert.ok(missing.message.includes("重新连接"));
  const unauthorized = await inspectLedgerTools(
    undefined,
    () => Promise.resolve("test-oauth"),
    () => Promise.reject(new LedgerConnectionError(true))
  );
  assert.deepEqual(unauthorized, missing);
});

test("provider and OAuth failures never print secrets, paths or raw errors", async () => {
  const secret = "private-test-token";
  const fail = () => Promise.reject(new Error(`/private/path/${secret}`));
  const oauth = await inspectLedgerTools(undefined, fail, fail);
  const provider = await inspectLedgerTools(secret, fail, fail);
  const echoed = await inspectLedgerTools(secret, fail, () =>
    Promise.resolve([{ name: secret, parameters: [] }])
  );
  for (const result of [oauth, provider, echoed]) {
    assert.equal(result.ok, false);
    assert.doesNotMatch(result.message, privateDetails);
  }
});
