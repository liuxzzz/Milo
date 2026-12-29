import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import {
  localPanelFor,
  readDraft,
  writeDraft,
} from "../components/assistant-ui/chat-session";
import { watchBusyConversation } from "../components/assistant-ui/conversation-api";
import {
  allocationMode,
  draftKey,
} from "../components/assistant-ui/history-ui";

test("local commands open a confirmation panel without persisting text in any composer draft", (t) => {
  const entries = new Map<string, string>();
  const original = Object.getOwnPropertyDescriptor(
    globalThis,
    "sessionStorage"
  );
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => entries.set(key, value),
      removeItem: (key: string) => entries.delete(key),
    },
  });
  t.after(() => {
    if (original) {
      Object.defineProperty(globalThis, "sessionStorage", original);
    } else {
      Reflect.deleteProperty(globalThis, "sessionStorage");
    }
  });
  const holdings = draftKey("one", null);
  const month = draftKey("one", "2026-01");
  const allocation = draftKey("one", allocationMode);
  writeDraft("一月盈亏", month);
  writeDraft("按占比排列", allocation);
  for (const [command, panel] of [
    ["  请帮我记住投资期限：3 至 5 年。 ", "memory"],
    ["M2改成关注毛利率", "memory"],
    ["个人记忆", "memory"],
    ["开启每周复盘", "periodic"],
  ]) {
    assert.ok(command);
    writeDraft("上季度收入", holdings);
    assert.equal(readDraft(holdings), "上季度收入");
    assert.equal(localPanelFor(command), panel);
    writeDraft(command, holdings);
    assert.equal(readDraft(holdings), "");
  }
  assert.equal(readDraft(month), "一月盈亏");
  assert.equal(readDraft(allocation), "按占比排列");
  assert.equal(entries.size, 2);
});

test("busy conversation polling never overlaps a slow response and stops in flight", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls: AbortSignal[] = [];
  let resume: (() => void) | undefined;
  const stop = watchBusyConversation((signal) => {
    calls.push(signal);
    return new Promise<void>((resolve) => {
      resume = resolve;
      signal.addEventListener("abort", () => resolve(), { once: true });
    });
  });
  t.after(stop);
  t.mock.timers.tick(1500);
  t.mock.timers.tick(9000);
  assert.equal(calls.length, 1);
  assert.ok(resume);
  resume();
  await flush();
  t.mock.timers.tick(1500);
  assert.equal(calls.length, 2);
  stop();
  assert.equal(calls[1]?.aborted, true);
  await flush();
  t.mock.timers.tick(9000);
  assert.equal(calls.length, 2);
});
