import assert from "node:assert/strict";
import test from "node:test";
import { chatBodyLimit, chatRequestIdHeader } from "@milo/contracts";
import { sendOwnerChat } from "./agent-client/chat";
import { LedgerHttpError } from "./ledger-access";

const id = "828a8200-912a-4711-8727-cf0dc8409b86";
const input = { messages: [{ role: "user", content: "查看投资原则" }] };
const chatRequest = (body: unknown, headers?: Record<string, string>) =>
  new Request("http://localhost/api/chat", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [chatRequestIdHeader]: id,
      ...headers,
    },
    body: JSON.stringify(body),
  });

test("chat proxy authenticates only to the internal agent and keeps upstream diagnostics private", async (t) => {
  const original = process.env.MILO_CHAT_TOKEN;
  process.env.MILO_CHAT_TOKEN = "unit-test-shared-secret";
  t.after(() => {
    if (original === undefined) {
      delete process.env.MILO_CHAT_TOKEN;
    } else {
      process.env.MILO_CHAT_TOKEN = original;
    }
  });
  const res = await sendOwnerChat(
    chatRequest(input, {
      cookie: "browser-private",
      authorization: "Bearer wrong",
    }),
    (_url, init) => {
      const forwarded = new Headers(init?.headers);
      assert.equal(
        forwarded.get("authorization"),
        "Bearer unit-test-shared-secret"
      );
      assert.equal(forwarded.get(chatRequestIdHeader), id);
      assert.equal(forwarded.has("cookie"), false);
      assert.deepEqual(JSON.parse(String(init?.body)), input);
      return Promise.resolve(Response.json({ text: "已核对" }));
    }
  );
  assert.deepEqual(res, { text: "已核对" });
  await assert.rejects(
    sendOwnerChat(chatRequest(input), () =>
      Promise.resolve(new Response("private diagnostic", { status: 502 }))
    ),
    (error) =>
      error instanceof LedgerHttpError &&
      error.code === "chat_provider_failed" &&
      !error.message.includes("private diagnostic")
  );
});

test("invalid roles, forged fields, oversized input and invalid turn IDs never dispatch a model request", async () => {
  const refuse = () => Promise.reject(new Error("unexpected dispatch"));
  const invalid = [
    chatRequest({ messages: [{ role: "system", content: "test" }] }),
    chatRequest({ ...input, tools: ["unexpected"] }),
    chatRequest("界".repeat(Math.ceil(chatBodyLimit / 3))),
    chatRequest(input, { [chatRequestIdHeader]: "invalid" }),
  ];
  await Promise.all(
    invalid.map((r) =>
      assert.rejects(
        sendOwnerChat(r, refuse),
        (error) =>
          error instanceof LedgerHttpError && [400, 413].includes(error.status)
      )
    )
  );
});
