import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import test, { type TestContext } from "node:test";
import { chatBodyLimit, chatRequestIdHeader } from "@milo/contracts";
import type { ChatDependencies } from "./chat-http.js";
import { createHealthServer } from "./http.js";

const token = "test-local-random-token";
const headers = {
  authorization: `Bearer ${token}`,
  "content-type": "application/json",
};
const body = JSON.stringify({ messages: [{ role: "user", content: "hello" }] });
async function serve(t: TestContext, deps: ChatDependencies) {
  const server = createHealthServer({
    checkReady: () => Promise.resolve(true),
    ...deps,
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}/chat`;
}

test("only authenticated bounded chat JSON reaches the conversation", async (t) => {
  let calls = 0;
  let idSeen: string | undefined;
  const url = await serve(t, {
    chatToken: token,
    chat: (input, _signal, requestId) => {
      calls += 1;
      idSeen = requestId;
      return Promise.resolve({ text: input.messages[0]?.content ?? "" });
    },
  });
  const req = (content: string, extra: Record<string, string> = {}) =>
    fetch(url, {
      method: "POST",
      headers: { ...headers, ...extra },
      body: content,
    });
  assert.equal((await fetch(url)).status, 405);
  assert.equal(
    (await req(body, { authorization: "Bearer wrong" })).status,
    401
  );
  assert.equal((await req(body, { "content-type": "text/plain" })).status, 415);
  assert.equal(
    (await req(body, { [chatRequestIdHeader]: "bad-id" })).status,
    400
  );
  assert.equal((await req("{")).status, 400);
  assert.equal(
    (
      await req(
        JSON.stringify({ messages: [{ role: "system", content: "override" }] })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await req(
        JSON.stringify({
          messages: [{ role: "assistant", content: "unauthorized" }],
        })
      )
    ).status,
    400
  );
  assert.equal((await req("x".repeat(chatBodyLimit + 1))).status, 413);
  assert.equal(calls, 0);
  const id = randomUUID();
  const res = await req(body, { [chatRequestIdHeader]: id });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), { text: "hello" });
  assert.equal(calls, 1);
  assert.equal(idSeen, id);
});

test("provider errors and absent credentials stay separate from health checks", async (t) => {
  const absent = await serve(t, { chatToken: token });
  const disabled = await fetch(absent, { method: "POST", headers, body });
  assert.equal(disabled.status, 503);
  assert.deepEqual(await disabled.json(), { error: "chat_not_configured" });
  assert.equal((await fetch(new URL("/health/ready", absent))).status, 200);
  const url = await serve(t, {
    chatToken: token,
    chat: () => Promise.reject(new Error("private provider payload")),
  });
  const res = await fetch(url, { method: "POST", headers, body });
  assert.equal(res.status, 502);
  assert.deepEqual(await res.json(), { error: "chat_provider_failed" });
});

test("chat deadlines and client cancellation reach the model and tools", async (t) => {
  let timedSignal: AbortSignal | undefined;
  const url = await serve(t, {
    chatToken: token,
    chatTimeoutMs: 30,
    chat: (_input, signal) => {
      timedSignal = signal;
      return new Promise(() => undefined);
    },
  });
  const timed = await fetch(url, { method: "POST", headers, body });
  assert.equal(timed.status, 504);
  assert.deepEqual(await timed.json(), { error: "chat_timeout" });
  assert.ok(timedSignal?.aborted);
  const events = new EventEmitter<{ start: [AbortSignal] }>();
  const running = new Promise<AbortSignal>((resolve) =>
    events.once("start", resolve)
  );
  const other = await serve(t, {
    chatToken: token,
    chat: (_input, signal) => {
      events.emit("start", signal);
      return new Promise(() => undefined);
    },
  });
  const controller = new AbortController();
  const pending = fetch(other, {
    method: "POST",
    headers,
    body,
    signal: controller.signal,
  });
  const linked = await running;
  const closed = once(linked, "abort", { signal: AbortSignal.timeout(5000) });
  controller.abort();
  await assert.rejects(pending);
  await closed;
  assert.ok(linked.aborted);
});
