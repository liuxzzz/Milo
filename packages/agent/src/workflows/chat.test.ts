import assert from "node:assert/strict";
import test from "node:test";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { createDeepSeekChat } from "../agents/chat.js";

test("DeepSeek chat sends the conversation and only reads evidence through a requested tool", async (t) => {
  let reads = 0;
  const consult = createTool({
    id: "review_filing",
    description: "Look up one requested filing.",
    inputSchema: z.strictObject({ issuer: z.literal("SMIC") }),
    execute: () => {
      reads += 1;
      return Promise.resolve({ evidence: "only requested evidence" });
    },
  });
  const bodies: string[] = [];
  const chat = createDeepSeekChat(
    { apiKey: "fixture-local-key", model: "fixture-model" },
    (url, init) => {
      assert.equal(String(url), "https://api.deepseek.com/chat/completions");
      assert.equal(init?.redirect, "error");
      assert.equal(
        new Headers(init?.headers).get("authorization"),
        "Bearer fixture-local-key"
      );
      const payload = String(init?.body);
      bodies.push(payload);
      const body = JSON.parse(payload);
      assert.equal(body.model, "fixture-model");
      assert.deepEqual(body.thinking, { type: "disabled" });
      assert.ok(!payload.includes("fixture-local-key"));
      const needsTool = bodies.length === 1;
      return Promise.resolve(
        Response.json({
          id: "fixture",
          object: "chat.completion",
          created: 1,
          model: body.model,
          choices: [
            {
              index: 0,
              finish_reason: needsTool ? "tool_calls" : "stop",
              message: needsTool
                ? {
                    role: "assistant",
                    content: null,
                    tool_calls: [
                      {
                        id: "fixture-call",
                        type: "function",
                        function: {
                          name: "review_filing",
                          arguments: JSON.stringify({ issuer: "SMIC" }),
                        },
                      },
                    ],
                  }
                : { role: "assistant", content: "已核对公告。" },
            },
          ],
        })
      );
    }
  );
  t.after(() => chat.close());
  const executed: string[] = [];
  const result = await chat.reply(
    [
      { role: "user", content: "研究中芯国际" },
      { role: "assistant", content: "你关心哪一项？" },
      { role: "user", content: "核对它最新的公告。" },
    ],
    { review_filing: consult },
    new AbortController().signal,
    (names) => executed.push(...names)
  );
  assert.equal(result.text, "已核对公告。");
  assert.equal(reads, 1);
  assert.deepEqual(executed, ["review_filing"]);
  assert.equal(bodies.length, 2);
  assert.ok(
    bodies[0]?.includes("研究中芯国际") &&
      !bodies[0].includes("only requested evidence")
  );
  assert.ok(bodies[1]?.includes("only requested evidence"));
});
