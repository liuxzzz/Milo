import assert from "node:assert/strict";
import test from "node:test";
import { parseChatMandateChange } from "./chat-change-mandate.js";

test("mandate controls take both action and unambiguous target from the latest user command", () => {
  const target = { source: "smic", issuerId: "688981" };
  for (const prompt of [
    "先暂停对中芯国际的长期跟踪",
    "请把中芯国际的委托暂停",
    "暂停跟踪 SMIC",
    "pause my SMIC mandate",
  ]) {
    assert.deepEqual(
      parseChatMandateChange(prompt),
      { action: "pause", target },
      prompt
    );
  }
  assert.deepEqual(parseChatMandateChange("请恢复刚才创建的中芯国际委托"), {
    action: "resume",
    target,
  });
  assert.deepEqual(parseChatMandateChange("stop tracking AAPL"), {
    action: "stop",
    target: { source: "sec", issuerId: "0000320193" },
  });
  const id = "d2e7f9e4-6c1d-41c4-909a-e71ab3901092";
  assert.deepEqual(parseChatMandateChange(`结束委托 ${id}`), {
    action: "stop",
    target: { id },
  });
  for (const prompt of [
    "如果我暂停中芯国际的委托会怎样？",
    "不要停止跟踪中芯国际",
    "暂停中芯国际和英伟达的委托",
    "停止委托",
    "结束这个委托",
    "怎么恢复中芯国际的委托？",
    "结束中芯国际的委托吗？",
    "暂停跟踪SMIC等有消息了再恢复",
    "这个例子是：停止跟踪 AAPL",
    "停止跟踪某家持仓，猜一下是哪家",
  ]) {
    assert.equal(parseChatMandateChange(prompt), null, prompt);
  }
});
