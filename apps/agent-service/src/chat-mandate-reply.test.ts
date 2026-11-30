import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { replyToMandateCommand } from "./chat-mandate-reply.js";

test("the four explicit commands report the write result even when the model would falsely say it ended the mandate", async () => {
  const id = randomUUID();
  const writes: string[] = [];
  let modelCalls = 0;
  const fictitiousConfirmation = () => {
    modelCalls += 1;
    return Promise.resolve({ text: `委托 ${id} 已结束（模型猜测）。` });
  };
  let status = "active";
  const tools = {
    create_mandate: {
      execute: () => {
        writes.push("create");
        return {
          status: "recorded",
          mandate: {
            mandateId: id,
            status,
            company: "中芯国际",
            cadence: "weekly",
          },
        };
      },
    },
    change_mandate: {
      execute: () => {
        writes.push("change");
        return { outcome: "changed", mandate: { id, status } };
      },
    },
  };
  const send = (userText: string, requestId = randomUUID()) =>
    replyToMandateCommand(
      { userText, requestId },
      tools,
      fictitiousConfirmation
    );
  const created = await send("每周帮我跟踪中芯国际的经营现金流同比变化。");
  assert.ok(created.text.includes("每周委托") && created.text.includes(id));
  status = "paused";
  assert.ok((await send("暂停中芯国际的委托")).text.includes("已暂停"));
  status = "active";
  assert.ok((await send("恢复中芯国际的委托")).text.includes("已恢复"));
  const replayId = randomUUID();
  const noReceipt = await send("结束中芯国际的委托", replayId);
  assert.ok(
    noReceipt.text.includes("跟踪中") && !noReceipt.text.includes("已结束")
  );
  status = "stopped";
  assert.ok(
    (await send("结束中芯国际的委托", replayId)).text.includes("已结束")
  );
  assert.equal(modelCalls, 0);
  assert.deepEqual(writes, ["create", "change", "change", "change", "change"]);
});
test("ambiguous or unavailable writes never fall through to model prose; ordinary research remains conversational", async () => {
  const question = "结束中芯国际的委托";
  const id = randomUUID();
  const results: unknown[] = [
    { outcome: "ambiguous", candidates: [{ id, question: "核对现金流" }] },
    { outcome: "unavailable", message: "无法核实状态。" },
    undefined,
  ];
  let creates = 0;
  const tools = {
    create_mandate: {
      execute: () => {
        creates += 1;
      },
    },
    change_mandate: { execute: () => results.shift() },
  };
  let modelCalls = 0;
  const model = () => {
    modelCalls += 1;
    return Promise.resolve({ text: "模型回复" });
  };
  const run = () =>
    replyToMandateCommand(
      { userText: question, requestId: randomUUID() },
      tools,
      model
    );
  assert.ok((await run()).text.includes(id));
  assert.equal((await run()).text, "无法核实状态。");
  assert.ok((await run()).text.includes("未能核实"));
  assert.ok(
    (
      await replyToMandateCommand(
        { userText: "每周帮我跟踪中芯国际" },
        tools,
        model
      )
    ).text.includes("缺少操作编号")
  );
  assert.equal(modelCalls, 0);
  assert.equal(creates, 0);
  assert.equal(
    (
      await replyToMandateCommand(
        { userText: "解释经营现金流是什么？" },
        tools,
        model
      )
    ).text,
    "模型回复"
  );
  assert.equal(modelCalls, 1);
});
