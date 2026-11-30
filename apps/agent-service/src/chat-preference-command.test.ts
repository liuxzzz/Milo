import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { ToolsInput } from "@mastra/core/agent";
import { createTool, Tool } from "@mastra/core/tools";
import { z } from "zod";
import { handleChatPreferenceCommand } from "./chat-preference-command.js";

const requestId = randomUUID();
const schema = z.strictObject({
  field: z.enum(["horizon", "criteria"]),
  value: z.string(),
});
type Edit = z.infer<typeof schema>;
function writing(execute: (edit: Edit) => Promise<unknown>) {
  return {
    save_preference: createTool({
      id: "save_preference",
      description: "save",
      inputSchema: schema,
      execute,
    }),
  };
}
async function call(tools: ToolsInput, edit: Edit) {
  assert.deepEqual(Object.keys(tools), ["save_preference"]);
  const observed = tools.save_preference;
  assert.ok(observed instanceof Tool && observed.execute);
  return await observed.execute(edit, {});
}
const falseClaim = { text: "我已按你的要求永久保存。" };
test("an explicit preference save is confirmed only by a matching successful receipt", async () => {
  const userText = "记住我的投资原则，先看现金流";
  const edit = { field: "criteria", value: "先看现金流" } as const;
  const states = [
    "saved",
    "already_applied",
    "missing",
    "conflict",
    "unavailable",
    "no-call",
    "wrong-field",
  ] as const;
  await Promise.all(
    states.map(async (status) => {
      let writes = 0;
      const tools = writing((draft) => {
        writes += 1;
        assert.deepEqual(draft, edit);
        return Promise.resolve(
          status === "missing"
            ? undefined
            : {
                field: status === "wrong-field" ? "horizon" : "criteria",
                status: status === "wrong-field" ? "saved" : status,
              }
        );
      });
      const response = await handleChatPreferenceCommand(
        { userText, requestId },
        tools,
        async (available) => {
          if (status !== "no-call") {
            await Promise.all([call(available, edit), call(available, edit)]);
          }
          return falseClaim;
        }
      );
      assert.equal(writes, status === "no-call" ? 0 : 1);
      assert.ok(response);
      if (status === "no-call") {
        assert.ok(response.text.includes("请告诉我"));
      } else if (status === "saved") {
        assert.ok(
          response.text.includes("已保存投资原则") &&
            response.text.includes(edit.value)
        );
      } else if (status === "already_applied") {
        assert.ok(response.text.includes("已有保存记录"));
      } else {
        assert.ok(response.text.includes("未能核实"));
      }
    })
  );
});
test("owner quotations can be reused across turns, and a later provider failure preserves the receipt", async () => {
  const turn = {
    requestId,
    userText: "记住刚才说的投资期限",
    recentUserTexts: ["我准备长期投资五年"],
  };
  const result = await handleChatPreferenceCommand(
    turn,
    writing((draft) => {
      assert.deepEqual(draft, { field: "horizon", value: "五年" });
      return Promise.resolve({ status: "saved", field: "horizon" });
    }),
    async (tools) => {
      await call(tools, { field: "horizon", value: "五年" });
      throw new Error("provider unavailable after write");
    }
  );
  assert.ok(
    result?.text.includes("已保存投资期限") && result.text.includes("五年")
  );
});
test("ordinary reads and holdings refresh use the normal agent; missing IDs and ungrounded values cannot confirm a save", async () => {
  const tools = writing(() => {
    throw new Error("unexpected write");
  });
  const noModel = () => {
    throw new Error("unexpected model call");
  };
  await Promise.all(
    [
      "我保存过哪些投资原则？",
      "保存的投资原则有哪些？",
      "更新我的持仓",
      "如果我让你保存投资期限呢？",
    ].map(async (userText) => {
      assert.deepEqual(
        await handleChatPreferenceCommand(
          { userText, requestId },
          tools,
          noModel
        ),
        null
      );
    })
  );
  const noId = await handleChatPreferenceCommand(
    { userText: "保存我的投资期限为五年" },
    tools,
    noModel
  );
  assert.ok(noId?.text.includes("缺少操作编号"));
  const unknown = await handleChatPreferenceCommand(
    { userText: "保存我的投资期限", requestId },
    tools,
    async (available) => {
      await call(available, { field: "horizon", value: "五年" });
      await call(available, { field: "horizon", value: "投资期限" });
      return falseClaim;
    }
  );
  assert.ok(unknown?.text.includes("请告诉我"));
});
