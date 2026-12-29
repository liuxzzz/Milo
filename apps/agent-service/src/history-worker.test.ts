import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { checkHistoryQueue, startHistoryWorker } from "./history-worker.js";

test("the history worker sends only a due job ID to the existing trusted Web origin", async (t) => {
  const prior = process.env.MILO_WEB_URL;
  t.after(() => {
    if (prior === undefined) {
      delete process.env.MILO_WEB_URL;
    } else {
      process.env.MILO_WEB_URL = prior;
    }
  });
  const id = randomUUID();
  const queue = { ready: () => Promise.resolve(id) };
  const { signal } = new AbortController();
  const caller = t.mock.method(
    globalThis,
    "fetch",
    (url: URL, init: RequestInit) => {
      assert.equal(url.href, "http://127.0.0.1:3040/api/internal/history-sync");
      assert.equal(
        new Headers(init.headers).get("authorization"),
        "Bearer local-test"
      );
      assert.equal(init.redirect, "error");
      assert.equal(init.method, "POST");
      assert.equal(init.body, JSON.stringify({ id }));
      return Promise.resolve(Response.json({ status: "checked" }));
    }
  );
  process.env.MILO_WEB_URL = "http://127.0.0.1:3040";
  await checkHistoryQueue(
    { ready: () => Promise.resolve(null) },
    "local-test",
    signal
  );
  assert.equal(caller.mock.callCount(), 0);
  await checkHistoryQueue(queue, "local-test", signal);
  for (const target of [
    "https://example.invalid",
    "http://user@127.0.0.1",
    "file:///tmp/demo",
  ]) {
    process.env.MILO_WEB_URL = target;
    // biome-ignore lint/performance/noAwaitInLoops: Each call reads a different process-wide URL.
    await assert.rejects(checkHistoryQueue(queue, "local-test", signal));
  }
  await assert.rejects(
    checkHistoryQueue(queue, "local-test", AbortSignal.abort())
  );
  assert.equal(caller.mock.callCount(), 1);
});

test("history waits after failure, resumes the normal interval and cancels the idle timer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let polls = 0;
  const failures: unknown[][] = [];
  const queue = {
    ready() {
      polls += 1;
      if (polls === 1) {
        throw new Error("private queue");
      }
      return Promise.resolve(null);
    },
  };
  const onFailure = (...args: unknown[]) => failures.push(args);
  await startHistoryWorker(queue, "  ", onFailure)();
  assert.equal(polls, 0);
  const stop = startHistoryWorker(queue, "test-only", onFailure);
  t.after(stop);
  assert.equal(polls, 1);
  await flush();
  assert.deepEqual(failures, [[]]);
  t.mock.timers.tick(19_999);
  await flush();
  assert.equal(polls, 1);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(polls, 2);
  t.mock.timers.tick(4000);
  await flush();
  assert.equal(polls, 3);
  await Promise.all([stop(), stop()]);
  t.mock.timers.tick(40_000);
  await flush();
  assert.equal(polls, 3);
  assert.deepEqual(failures, [[]]);
});
