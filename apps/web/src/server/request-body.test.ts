import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PATCH as markFiling } from "../app/api/filing-inbox/route";
import { POST as decide } from "../app/api/mandates/[id]/filings/[accession]/decisions/route";
import { PATCH as edit } from "../app/api/mandates/[id]/route";
import { POST as create } from "../app/api/mandates/route";
import { POST as saveThesis } from "../app/api/theses/[source]/[issuerId]/route";
import { sendOwnerChat } from "./agent-client/chat";
import { LedgerHttpError } from "./ledger-access";
import { readBoundedJson } from "./request-body";

const origin = "http://localhost:3000";
const privateInput = /密|private|SyntaxError/u;
const id = randomUUID();
const actions = [
  ["create mandate", "POST", create],
  [
    "edit mandate",
    "PATCH",
    (request: Request) => edit(request, { params: Promise.resolve({ id }) }),
  ],
  [
    "file decision",
    "POST",
    (request: Request) =>
      decide(request, {
        params: Promise.resolve({ id, accession: "0000000123-26-000001" }),
      }),
  ],
  ["mark filing", "PATCH", markFiling],
  [
    "save thesis",
    "POST",
    (request: Request) =>
      saveThesis(request, {
        params: Promise.resolve({ source: "smic", issuerId: "688981" }),
      }),
  ],
] as const;

for (const [name, method, action] of actions) {
  test(`${name} authenticates before parsing bounded private JSON`, async () => {
    const tooLarge = JSON.stringify({ note: "密".repeat(24_000) });
    const respond = async (
      body: string,
      status: number,
      type = "application/json",
      from = origin
    ) => {
      const request = new Request(origin, {
        method,
        headers: { origin: from, "content-type": type },
        body,
      });
      const response = await action(request);
      assert.equal(response.status, status);
      assert.equal(response.headers.get("Cache-Control"), "private, no-store");
      assert.doesNotMatch(await response.text(), privateInput);
      return request.bodyUsed;
    };
    assert.equal(
      await respond(tooLarge, 403, "application/json", "https://other.invalid"),
      false
    );
    assert.equal(await respond(tooLarge, 415, "text/plain"), false);
    await respond(tooLarge, 413);
    await respond('{"private":', 400, "application/json; charset=utf-8");
  });
}

test("invalid UTF-8 in a valid-looking chat never reaches the agent", async (t) => {
  t.mock.property(process, "env", {
    NODE_ENV: "test",
    MILO_CHAT_TOKEN: "test-only",
  });
  let calls = 0;
  const invalid = Buffer.concat([
    Buffer.from('{"messages":[{"role":"user","content":"'),
    Buffer.from([0xff]),
    Buffer.from('"}]}'),
  ]);
  const request = new Request(origin, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: invalid,
  });
  await assert.rejects(
    sendOwnerChat(request, () => {
      calls += 1;
      return Promise.resolve(Response.json({ text: "unexpected" }));
    }),
    (error) => error instanceof LedgerHttpError && error.status === 400
  );
  assert.equal(calls, 0);
});

test("stream size uses bytes across chunk boundaries, including a misleading length", async () => {
  const bytes = new TextEncoder().encode('"本机"');
  let cancelled = 0;
  function stream(length: number) {
    let offset = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (offset === bytes.length) {
            controller.close();
            return;
          }
          controller.enqueue(bytes.slice(offset, offset + 1));
          offset += 1;
        },
        cancel() {
          cancelled += 1;
          throw new Error("private transport error");
        },
      },
      { highWaterMark: 0 }
    );
    const init = {
      method: "POST",
      body,
      duplex: "half",
      headers: {
        "content-type": "Application/JSON; charset=utf-8",
        "content-length": String(length),
      },
    };
    return new Request(origin, init);
  }
  const exact = stream(bytes.byteLength);
  assert.equal(await readBoundedJson(exact, bytes.byteLength), "本机");
  assert.equal(exact.body?.locked, false);
  for (const value of [1, 99]) {
    const request = stream(value);
    // biome-ignore lint/performance/noAwaitInLoops: Inspect lock release after each rejected stream.
    await assert.rejects(readBoundedJson(request, 4), {
      status: 413,
      code: "chat_too_large",
    });
    assert.equal(request.body?.locked, false);
  }
  assert.equal(cancelled, 2);
});

test("an interrupted upload never publishes its partial body or transport details", async () => {
  const init = {
    method: "POST",
    duplex: "half",
    headers: { "content-type": "application/json" },
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("{}"));
      },
      pull(controller) {
        controller.error(new Error("private-account"));
      },
    }),
  };
  const request = new Request(origin, init);
  await assert.rejects(readBoundedJson(request, 512), {
    status: 400,
    code: "invalid_body",
    message: "未能读取完整的提交内容。",
  });
  assert.equal(request.body?.locked, false);
});
