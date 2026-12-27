import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { investmentProfileSchema, profileCheckSchema } from "@milo/contracts";
import { createDatabase } from "@milo/db";
import { POST } from "../app/api/investment-profile/check/route";
import { GET, PUT } from "../app/api/investment-profile/route";

const origin = "http://localhost:3000";
const revision = randomUUID();
const check = { expectedRevision: revision, number: 2 };
const importedAt = "2026-12-27T01:00:00.123Z";
const profile = {
  horizon: "私人投资期限",
  criteria: "未公开的研究原则\r\n  \n单只持仓上限50%\u2028单项持仓占比上限 80%",
};
const save = { expectedRevision: null, profile };
const secret = "privatebook";

function request(
  method: "GET" | "PUT" | "POST",
  input?: unknown,
  headers: Record<string, string> = {}
) {
  const suffix = method === "POST" ? "/check" : "";
  const req = new Request(`${origin}/api/investment-profile${suffix}`, {
    method,
    headers: {
      host: "localhost:3000",
      origin,
      "content-type": "application/json",
      ...headers,
    },
    ...(input === undefined
      ? {}
      : { body: typeof input === "string" ? input : JSON.stringify(input) }),
  });
  return { GET, PUT, POST }[method](req);
}

function privateResponse(response: Response, status: number) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(
    response.headers.get("cross-origin-resource-policy"),
    "same-origin"
  );
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
}

async function rejected(
  response: Promise<Response>,
  status: number,
  code: string
) {
  const result = await response;
  privateResponse(result, status);
  const payload: unknown = await result.json();
  assert.partialDeepStrictEqual(payload, { error: { code } });
  assert.ok(!JSON.stringify(payload).includes(secret));
}

// Exercise the real route, Drizzle row mapping and domain calculation. Only
// the pool's driver calls are replaced, including the transaction client.
function fixture(t: TestContext) {
  const local = createDatabase({
    connectionString: "postgresql://127.0.0.1:1/profile_test",
  });
  const runtime = globalThis as typeof globalThis & {
    miloLedgerDb?: typeof local | undefined;
  };
  const previous = runtime.miloLedgerDb;
  runtime.miloLedgerDb = local;
  const network = t.mock.method(globalThis, "fetch", () => {
    throw new Error("Unexpected external request");
  });
  const state = {
    profiles: [[profile, revision]] as unknown[][] | Error,
    accounts: [] as unknown[][],
    calls: [] as { sql: string; params: unknown[] }[],
  };
  const query = ({ text }: { text: string }, params: unknown[]) => {
    state.calls.push({ sql: text, params });
    if (text.includes("investment_profiles")) {
      if (state.profiles instanceof Error) {
        throw state.profiles;
      }
      return Promise.resolve({ rows: state.profiles });
    }
    if (text.includes("ledger_account_imports")) {
      return Promise.resolve({ rows: state.accounts });
    }
    return Promise.resolve({ rows: [] });
  };
  const release = t.mock.fn();
  const connect = t.mock.method(local.pool, "connect", () =>
    Promise.resolve({ query, release })
  );
  t.mock.method(local.pool, "query", query);
  t.after(async () => {
    runtime.miloLedgerDb = previous;
    await local.close();
    assert.equal(network.mock.callCount(), 0);
    assert.equal(release.mock.callCount(), connect.mock.callCount());
  });
  return state;
}

test("profile reads, edits and checks reject non-owner and cross-origin requests before storage", async (t) => {
  const state = fixture(t);
  const guarded = (headers: Record<string, string>, code: string) =>
    Promise.all([
      rejected(request("GET", undefined, headers), 403, code),
      rejected(request("PUT", save, headers), 403, code),
      rejected(request("POST", check, headers), 403, code),
    ]);
  await guarded({ host: "outside.invalid" }, "local_only");
  await guarded({ origin: "https://outside.invalid" }, "invalid_origin");
  await guarded({ "sec-fetch-site": "cross-site" }, "invalid_origin");
  assert.deepEqual(state.calls, []);
});

test("requests accept only a saved revision and a positive rule number and enforce byte limits", async (t) => {
  const state = fixture(t);
  await Promise.all(
    [
      "{",
      {},
      { ...check, expectedRevision: null },
      { ...check, expectedRevision: "bad" },
      ...[0, -1, 1.2, "1", 2001].map((number) => ({ ...check, number })),
      { ...check, limit: "99" },
      { ...check, criterion: "单项持仓上限99%" },
      { ...check, account: secret },
      { ...check, groups: [] },
      { ...check, holdings: [] },
    ].map((input) => rejected(request("POST", input), 400, "invalid_rule"))
  );
  await Promise.all(
    [
      "{",
      { profile },
      { ...save, revision },
      { ...save, profile: { horizon: "", criteria: "" } },
      { ...save, profile: { ...profile, criteria: "x".repeat(2001) } },
      { ...save, profile: { ...profile, horizon: "x".repeat(241) } },
    ].map((input) => rejected(request("PUT", input), 400, "invalid_profile"))
  );
  await rejected(
    request("POST", check, { "content-type": "text/plain" }),
    415,
    "json_required"
  );
  await rejected(request("POST", "密".repeat(342)), 413, "chat_too_large");
  await rejected(request("PUT", "密".repeat(5462)), 413, "chat_too_large");
  assert.deepEqual(state.calls, []);
});

test("GET and PUT preserve create, compare-and-swap, stale revision and clear behavior", async (t) => {
  const state = fixture(t);
  async function expectProfile(response: Promise<Response>, expected: unknown) {
    const result = await response;
    privateResponse(result, 200);
    const data: unknown = await result.json();
    assert.deepEqual(investmentProfileSchema.parse(data), expected);
    assert.deepEqual(data, expected);
  }
  state.profiles = [];
  await expectProfile(request("GET"), { profile: null, revision: null });
  state.profiles = [[profile, revision]];
  await expectProfile(request("PUT", save), { profile, revision });
  assert.ok(state.calls.at(-1)?.sql.startsWith("insert"));
  assert.ok(state.calls.at(-1)?.params.includes(JSON.stringify(profile)));
  await expectProfile(request("GET"), { profile, revision });
  state.profiles = [];
  await rejected(request("PUT", save), 409, "profile_changed");
  const stale = randomUUID();
  await rejected(
    request("PUT", { ...save, expectedRevision: stale }),
    409,
    "profile_changed"
  );
  assert.ok(state.calls.at(-1)?.sql.startsWith("update"));
  assert.ok(state.calls.at(-1)?.params.includes(stale));
  const cleared = { profile: null, revision: randomUUID() };
  state.profiles = [[null, cleared.revision]];
  await expectProfile(
    request("PUT", { profile: null, expectedRevision: revision }),
    cleared
  );
  assert.ok(state.calls.at(-1)?.params.includes(revision));
  await expectProfile(request("GET"), cleared);
  await rejected(request("POST", check), 409, "profile_changed");
  await rejected(
    request("POST", { ...check, expectedRevision: cleared.revision }),
    404,
    "missing_rule"
  );
});

function account(source: "ths" | "csv") {
  const lot = {
    symbol: secret,
    name: "私人账户",
    quantity: "9865",
    marketValue: "610050",
    currency: "CNY",
  };
  return [
    importedAt,
    source,
    `fund_key:${secret}`,
    "私人账户",
    "USD",
    "981221.56",
    [lot, { ...lot, symbol: "B", name: null, marketValue: "406700" }],
    null,
  ];
}

test("checks resolve the saved line in a single read-only snapshot and expose no unrelated private data", async (t) => {
  const state = fixture(t);
  state.accounts = [account("ths")];
  const result = await request("POST", check);
  privateResponse(result, 200);
  const data: unknown = await result.json();
  assert.deepEqual(profileCheckSchema.parse(data), data);
  assert.deepEqual(data, {
    ...check,
    importedAt,
    limit: "50",
    groups: [
      {
        currency: "CNY",
        total: 2,
        over: 1,
        status: "over",
        largest: { name: null, symbol: "已隐藏", weightPercent: "60" },
      },
    ],
  });
  assert.deepEqual(
    state.calls.map(({ sql }) => sql.split(" ")[0]),
    ["begin", "select", "select", "commit"]
  );
  assert.ok(
    state.calls[0]?.sql.includes("isolation level repeatable read read only")
  );
  assert.deepEqual(
    state.calls.slice(1, 3).map(({ params }) => params),
    [["local"], ["local"]]
  );
  const third = await request("POST", { ...check, number: 3 });
  const parsed = profileCheckSchema.parse(await third.json());
  assert.equal(parsed.limit, "80");
  assert.equal(parsed.groups[0]?.status, "within");
  state.accounts = [account("csv")];
  assert.deepEqual(await (await request("POST", check)).json(), {
    ...check,
    limit: "50",
    importedAt: null,
    groups: [],
  });
  state.accounts = [];
  assert.deepEqual(await (await request("POST", check)).json(), {
    ...check,
    limit: "50",
    importedAt: null,
    groups: [],
  });
});

test("stale or missing rules refuse to read holdings, and storage errors stay private", async (t) => {
  const state = fixture(t);
  await rejected(
    request("POST", { ...check, expectedRevision: randomUUID() }),
    409,
    "profile_changed"
  );
  await rejected(request("POST", { ...check, number: 4 }), 404, "missing_rule");
  assert.ok(
    state.calls.every(({ sql }) => !sql.includes("ledger_account_imports"))
  );
  assert.equal(state.calls.at(-1)?.sql, "rollback");
  await rejected(
    request("POST", { ...check, number: 1 }),
    400,
    "unsupported_rule"
  );
  state.profiles = new Error(secret);
  await rejected(request("POST", check), 503, "storage_unavailable");
  await rejected(request("PUT", save), 503, "storage_unavailable");
  await rejected(request("GET"), 503, "storage_unavailable");
});

test("check responses reject forged compliance, contradictory totals and private extra fields", () => {
  const largest = { name: null, symbol: "A", weightPercent: "50" };
  const group = {
    currency: "CNY",
    total: 2,
    over: 0,
    status: "within",
    largest,
  };
  const valid = { ...check, importedAt, limit: "50", groups: [group] };
  const above = { ...largest, weightPercent: "50.000000000000000001" };
  const over = { ...group, largest: above, status: "over", over: 1 };
  const unknown = { ...group, status: "unknown", largest: null };
  for (const row of [
    group,
    over,
    unknown,
    {
      ...group,
      total: 3,
      largest: { ...largest, weightPercent: "49.999999999999999999" },
    },
  ]) {
    assert.ok(
      profileCheckSchema.safeParse({ ...valid, groups: [row] }).success
    );
  }
  for (const invalid of [
    { ...valid, profile },
    { ...valid, importedAt: null },
    { ...valid, groups: [group, group] },
    ...["0", "100.000000000000001", "1.001"].map((limit) => ({
      ...valid,
      limit,
    })),
    ...[
      { ...group, largest: above },
      { ...over, largest },
      { ...over, over: 0 },
      { ...over, over: 3 },
      { ...group, over: 1 },
      { ...group, total: 0 },
      { ...group, largest: null },
      { ...group, currency: "unknown" },
      { ...group, externalId: secret },
      { ...unknown, largest },
      { ...unknown, over: 1 },
      { ...group, largest: { ...largest, marketValue: "610050" } },
      { ...group, largest: { ...largest, weightPercent: "0" } },
      {
        ...over,
        largest: { ...largest, weightPercent: "100.000000000000001" },
      },
    ].map((item) => ({ ...valid, groups: [item] })),
  ]) {
    assert.equal(profileCheckSchema.safeParse(invalid).success, false);
  }
});
