import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import {
  checkMemory,
  loadMemory,
  MemoryConflict,
  saveMemory,
} from "../components/assistant-ui/personal-memory-api";

const url = "/api/investment-profile";
const secret = "private-test-content";
const profile = {
  horizon: "5年",
  criteria: `${secret}\r\n  \n单项持仓占比上限 ２０．００％\n单只持仓上限30%`,
};
const current = { revision: randomUUID(), profile };
const initial = { revision: null, profile: null };
const cleared = { revision: randomUUID(), profile: null };
const next = { horizon: "8年", criteria: "关注毛利率" };
const saved = { revision: randomUUID(), profile: next };
const check = {
  expectedRevision: current.revision,
  number: 2,
  limit: "20",
  importedAt: "2026-12-27T00:00:00Z",
  groups: [
    {
      currency: "CNY",
      total: 6,
      over: 1,
      status: "over",
      largest: {
        name: null,
        symbol: "ABC",
        weightPercent: "20.00000000000000001",
      },
    },
    {
      currency: "unknown",
      total: 1,
      over: 0,
      status: "unknown",
      largest: null,
    },
  ],
};

function fixture(t: TestContext) {
  const calls: { path: unknown; init: RequestInit }[] = [];
  const replies: (() => Response)[] = [];
  const respond = (body: unknown, status = 200) =>
    replies.push(() => Response.json(body, { status }));
  const { signal } = new AbortController();
  t.mock.method(globalThis, "fetch", (path: unknown, init: RequestInit) => {
    calls.push({ path, init });
    const reply = replies.shift();
    if (!reply) {
      throw new Error("unplanned request");
    }
    return Promise.resolve(reply());
  });
  return { calls, replies, respond, signal };
}

function safeError(cause: unknown) {
  assert.ok(cause instanceof Error);
  assert.ok(cause.message.length > 0);
  assert.ok(!cause.message.includes(secret));
  assert.equal(cause.cause, undefined);
  return true;
}

test("GET accepts a never-saved profile and a cleared revision, and rejects unversioned text", async (t) => {
  const { respond, signal, calls } = fixture(t);
  await Promise.all(
    [initial, current, cleared].map(async (data) => {
      respond(data);
      assert.deepEqual(await loadMemory(signal), data);
    })
  );
  await Promise.all(
    [
      { profile, revision: null },
      { profile: null },
      { revision: "bad", profile },
      { revision: randomUUID(), profile: { ...profile, criteria: "\u0000" } },
    ].map((invalid) => {
      respond(invalid);
      return assert.rejects(loadMemory(signal), safeError);
    })
  );
  assert.equal(calls.length, 7);
  for (const { path, init } of calls) {
    assert.equal(path, url);
    assert.equal(init.method, "GET");
    assert.equal(init.body, undefined);
    assert.equal(init.cache, "no-store");
    assert.equal(init.signal, signal);
  }
});

test("PUT sends only the expected revision and desired state, including after clearing", async (t) => {
  const { respond, signal, calls } = fixture(t);
  const transitions = [
    [initial, current],
    [current, cleared],
    [cleared, saved],
  ] as const;
  await Promise.all(
    transitions.map(async ([before, after], index) => {
      respond(after);
      assert.deepEqual(await saveMemory(before, after.profile, signal), after);
      const call = calls[index];
      assert.ok(call);
      assert.equal(call.path, url);
      assert.equal(call.init.method, "PUT");
      assert.equal(call.init.signal, signal);
      assert.equal(call.init.cache, "no-store");
      assert.equal(call.init.redirect, "error");
      assert.deepEqual(call.init.headers, {
        "Content-Type": "application/json",
      });
      assert.deepEqual(JSON.parse(String(call.init.body)), {
        expectedRevision: before.revision,
        profile: after.profile,
      });
    })
  );
  assert.equal(calls.length, 3);
});

test("a save requires the exact new contents and a fresh non-null revision even when clearing", async (t) => {
  const { respond, signal, calls } = fixture(t);
  await Promise.all(
    [
      { ...saved, revision: current.revision },
      { ...saved, revision: current.revision.toUpperCase() },
      { ...saved, revision: null },
      { ...saved, profile: { ...next, horizon: profile.horizon } },
      { ...saved, profile: { ...next, criteria: profile.criteria } },
      cleared,
    ].map((invalid) => {
      respond(invalid);
      return assert.rejects(saveMemory(current, next, signal), safeError);
    })
  );
  await Promise.all(
    [initial, saved, { ...cleared, revision: current.revision }].map(
      (invalid) => {
        respond(invalid);
        return assert.rejects(saveMemory(current, null, signal), safeError);
      }
    )
  );
  await assert.rejects(
    saveMemory(current, { ...next, horizon: "长".repeat(241) }, signal),
    safeError
  );
  assert.equal(calls.length, 9);
});

test("POST sends only the pinned ordinal, compares the normalized local cap and preserves exact weights", async (t) => {
  const { respond, signal, calls } = fixture(t);
  await Promise.all(
    [
      check,
      { ...check, limit: "20.00" },
      { ...check, groups: [], importedAt: null },
    ].map(async (result) => {
      respond(result);
      assert.deepEqual(await checkMemory(current, 2, signal), result);
    })
  );
  assert.equal(calls.length, 3);
  for (const { path, init } of calls) {
    assert.equal(path, `${url}/check`);
    assert.equal(init.method, "POST");
    assert.equal(init.signal, signal);
    assert.equal(init.cache, "no-store");
    assert.deepEqual(init.headers, { "Content-Type": "application/json" });
    assert.deepEqual(JSON.parse(String(init.body)), {
      expectedRevision: current.revision,
      number: 2,
    });
  }
});

test("invalid ordinals, unsupported rules and malformed inputs do not make a request", async (t) => {
  const { calls, signal } = fixture(t);
  await Promise.all(
    [0, -2, 1, 1.5, 4, Number.NaN].map((number) =>
      assert.rejects(checkMemory(current, number, signal), safeError)
    )
  );
  await Promise.all(
    [initial, cleared, { revision: null, profile }].map((snapshot) =>
      assert.rejects(checkMemory(snapshot, 2, signal), safeError)
    )
  );
  await assert.rejects(
    saveMemory({ profile, revision: null }, next, signal),
    safeError
  );
  assert.equal(calls.length, 0);
});

test("a stale, unrelated or inconsistent check receipt cannot be displayed", async (t) => {
  const { respond, signal, calls } = fixture(t);
  const [leader] = check.groups;
  assert.ok(leader);
  const invalids = [
    { ...check, expectedRevision: randomUUID() },
    { ...check, number: 3 },
    { ...check, limit: "19.99" },
    { ...check, importedAt: null },
    { ...check, groups: [leader, leader] },
    { ...check, groups: [{ ...leader, status: "within", over: 0 }] },
  ];
  await Promise.all(
    invalids.map((result) => {
      respond(result);
      return assert.rejects(checkMemory(current, 2, signal), safeError);
    })
  );
  assert.equal(calls.length, invalids.length);
});

test("HTTP failures expose no server details and 409 warns explicitly about replacing drafts", async (t) => {
  const { respond, signal, calls } = fixture(t);
  const requests = [
    () => loadMemory(signal),
    () => saveMemory(current, next, signal),
    () => checkMemory(current, 2, signal),
  ];
  const assertions: Promise<void>[] = [];
  for (const run of requests) {
    respond({ error: secret }, 409);
    assertions.push(
      assert.rejects(run(), (error: unknown) => {
        assert.ok(error instanceof MemoryConflict);
        assert.ok(error.message.includes("载入最新版"));
        assert.ok(error.message.includes("替换当前草稿"));
        return safeError(error);
      })
    );
    for (const status of [400, 401, 403, 404, 503]) {
      respond({ error: { message: secret } }, status);
      assertions.push(assert.rejects(run(), safeError));
    }
  }
  await Promise.all(assertions);
  assert.equal(calls.length, 18);
});

test("network failures, malformed JSON, cancellation and timeouts remain private with no retry", async (t) => {
  const { replies, calls, signal } = fixture(t);
  replies.push(
    () => {
      throw new Error(secret);
    },
    () => new Response(secret)
  );
  await assert.rejects(saveMemory(current, next, signal), safeError);
  await assert.rejects(loadMemory(signal), safeError);
  const timedOut = AbortSignal.abort(new DOMException(secret, "TimeoutError"));
  await assert.rejects(
    saveMemory(current, next, timedOut),
    (error: unknown) => {
      assert.ok(
        error instanceof Error &&
          error.message.includes("超时") &&
          error.message.includes("无法确认")
      );
      return safeError(error);
    }
  );
  const cancelled = new AbortController();
  replies.push(() => {
    cancelled.abort(new Error(secret));
    return Response.json(check);
  });
  await assert.rejects(checkMemory(current, 2, cancelled.signal), safeError);
  assert.equal(calls.length, 3);
});

test("a successful HTTP response cannot silently drop or alter a goal or risk preference", async (t) => {
  const { respond, signal } = fixture(t);
  const goal = "十年后退休";
  const riskPreference = "较保守";
  const target = { ...next, goal, riskPreference };
  await Promise.all(
    [
      { ...next, goal },
      { ...next, riskPreference },
      { ...target, goal: "进取" },
      { ...target, riskPreference: "进取" },
    ].map((incorrect) => {
      respond({ ...saved, profile: incorrect });
      return assert.rejects(saveMemory(current, target, signal), safeError);
    })
  );
  const expected = { ...saved, profile: target };
  respond(expected);
  assert.deepEqual(await saveMemory(current, target, signal), expected);
});
