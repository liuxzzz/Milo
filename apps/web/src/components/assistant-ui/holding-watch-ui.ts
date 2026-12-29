import type { HoldingAlert, WatchCheck, WatchStatus } from "@milo/contracts";
import {
  loadHoldingInbox,
  markHoldingRead,
  PeriodicRequestError,
  saveHoldingWatch,
} from "./periodic-api";

export type AlertRequest =
  | { kind: "load"; stack: string[]; command?: string }
  | { kind: "save"; watch: WatchStatus }
  | { kind: "read"; item: HoldingAlert; stack: string[] };

const on =
  /^(?:请|帮我|请帮我)?(?:启用|开启|打开|恢复|订阅|设置)(?:我的)?(?:仓位|持仓)(?:变化|变动)?提醒[。!！]?$/u;
const off =
  /^(?:请|帮我|请帮我)?(?:关闭|取消|暂停|停用)(?:我的)?(?:仓位|持仓)(?:变化|变动)?提醒[。!！]?$/u;
export function watchDraft(command: string, enabled: boolean) {
  const normalized = command.trim().replaceAll(/\s+/gu, "");
  const intent = enabled === true ? off : on;
  return intent.test(normalized);
}
export async function watchAction(action: AlertRequest, signal: AbortSignal) {
  if (action.kind === "read") {
    const { item, stack } = action;
    const update = await markHoldingRead(item, signal);
    // Another tab may have read other alerts, or the worker added new ones.
    const inbox = await loadHoldingInbox(stack.at(-1) ?? null, signal);
    const refreshed = inbox.items.find((v) => v.id === item.id);
    if (
      (refreshed && JSON.stringify(refreshed) !== JSON.stringify(update)) ||
      (inbox.before && stack.includes(inbox.before))
    ) {
      throw new PeriodicRequestError("持仓提醒已更新，请重新载入。");
    }
    return {
      stack,
      inbox,
      confirm: false,
      notice: "已标记为已读。",
    };
  }
  const stack = action.kind === "load" ? action.stack : [];
  let notice = "";
  let expected: string | null = null;
  if (action.kind === "save") {
    const draft = {
      expectedRevision: action.watch.revision,
      enabled: !action.watch.enabled,
      confirm: true,
    } as const;
    const receipt = await saveHoldingWatch(draft, signal);
    expected = receipt.revision;
    notice = receipt.enabled
      ? "已开启。下次导入持仓后会自动核对。"
      : "已关闭。已生成的提醒仍可查看。";
  }
  const inbox = await loadHoldingInbox(stack.at(-1) ?? null, signal);
  if (
    (expected && expected !== inbox.watch.revision) ||
    (inbox.before && stack.includes(inbox.before)) ||
    (action.kind === "save" && action.watch.enabled === inbox.watch.enabled)
  ) {
    throw new PeriodicRequestError("持仓提醒已更新，请重新载入。");
  }
  const confirm =
    action.kind === "load" &&
    watchDraft(action.command ?? "", inbox.watch.enabled);
  return { inbox, stack, confirm, notice };
}
const issues = {
  baseline: "已记录比较起点，等待下一份持仓。",
  source: "两次导入来源不同，已从新来源重新开始。",
  directory: "账户范围发生变化，本次未比较。",
  evidence: "没有可比较的账户。请核对数据时间、明细完整性、数量与品种标识。",
};
export function watchFinding(check: WatchCheck) {
  if (check.status !== "compared") {
    return issues[check.status];
  }
  const skipped = check.skipped ? `，跳过 ${check.skipped} 个` : "";
  const counts = `核对 ${check.compared} 个账户${skipped}。数量或列表变化 ${check.changes} 项。`;
  if (check.limit === "checked") {
    return `${counts}新超过单项上限 ${check.crossings} 项。`;
  }
  return (
    counts +
    (check.limit === "none"
      ? "没有可核对的单项上限。"
      : "持仓范围、时点、币种或市值等依据不足，未核对占比。")
  );
}
export function watchSummary(watch?: WatchStatus) {
  if (!watch?.enabled) {
    return "未开启";
  }
  if (watch.pending) {
    return "有新持仓待核对";
  }
  return watch.through
    ? `最近处理的快照 · ${sourceTime(watch.through)} 导入`
    : "等待首次导入";
}
const shanghai = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "medium",
  timeStyle: "medium",
  hourCycle: "h23",
  timeZone: "Asia/Shanghai",
});
export function sourceTime(date: string) {
  if (date.length === 10) {
    return date;
  }
  const time = new Date(date);
  const ms = time.getMilliseconds();
  return shanghai.format(time) + (ms ? `.${String(ms).padStart(3, "0")}` : "");
}
