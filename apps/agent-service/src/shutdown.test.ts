import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { createHealthServer } from "./http.js";
import { drainAndClose, trackChat } from "./shutdown.js";

test("HTTP shutdown interrupts a chat response but waits for its local work to release the database", async (t) => {
  const controller = new AbortController();
  let enter: (() => void) | undefined;
  const started = new Promise<void>((resolve) => {
    enter = resolve;
  });
  let finish: (() => void) | undefined;
  const transaction = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const steps: string[] = [];
  const tracked = trackChat(async (_body, signal) => {
    enter?.();
    await transaction;
    steps.push(signal.aborted ? "rollback" : "commit");
    signal.throwIfAborted();
    return { text: "ok" };
  });
  const server = createHealthServer({
    chat: tracked.chat,
    chatToken: "test",
    checkReady: () => Promise.resolve(true),
    shutdownSignal: controller.signal,
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    finish?.();
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const response = fetch(`http://127.0.0.1:${address.port}/chat`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer test",
    },
    body: JSON.stringify({ messages: [{ role: "user", content: "hello" }] }),
  });
  await Promise.race([
    started,
    response.then(() => assert.fail("chat did not run")),
  ]);
  controller.abort();
  const closing = drainAndClose(
    [tracked.drain],
    [() => Promise.resolve(steps.push("database"))]
  );
  const result = await response;
  assert.equal(result.status, 503);
  assert.deepEqual(await result.json(), { error: "chat_unavailable" });
  assert.deepEqual(steps, []);
  assert.ok(finish);
  finish();
  await closing;
  assert.deepEqual(steps, ["rollback", "database"]);
});

test("early cleanup failures cannot skip other workers or close their pools too soon", async () => {
  const steps: string[] = [];
  const fail = () => {
    throw new Error("private connection string");
  };
  const done = drainAndClose(
    [
      fail,
      async () => {
        await flush();
        steps.push("worker");
      },
    ],
    [fail, () => Promise.resolve(steps.push("database"))]
  );
  await assert.rejects(done, { message: "Agent service shutdown failed" });
  assert.deepEqual(steps, ["worker", "database"]);
});
