import type {
  PeriodicCadence,
  PeriodicEdition,
  PeriodicInbox,
  PeriodicPlan,
  SavePeriodicPlan,
} from "@milo/contracts";
import { loadPeriodicInbox } from "./periodic-api";

export const planLabels = {
  daily: "每日复盘",
  weekly: "每周复盘",
  monthly: "每月复盘",
};
export const schedules = {
  daily:
    "每天 09:00 复盘前一个自然日，周末照常生成。缺少盈亏记录时不按零计算。",
  weekly: "每周一 09:00 复盘上周一到上周日。",
  monthly: "每月 1 日 09:00 复盘上个自然月。",
};
export const alertLabels = { all: "全部提醒", deviations: "仅原则偏差" };
const beijing = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Shanghai",
});
export function periodicTime(value: string) {
  return beijing.format(new Date(value));
}

export function planDue(plan: PeriodicPlan, now = Date.now()) {
  return (
    plan.enabled && plan.nextDueAt !== null && Date.parse(plan.nextDueAt) <= now
  );
}

export function inboxDelay(inbox: PeriodicInbox, now = Date.now()) {
  const waiting =
    inbox.watch?.pending ||
    inbox.plans.some((plan) => planDue(plan, now)) ||
    inbox.items.some((item) => item.body.kind === "missing");
  return waiting ? 5000 : 60_000;
}

// Poll only the first inbox page. A foreground action can synchronously stop
// the timer and invalidate even a response whose body has already arrived.
export function watchPeriodicInbox(
  initial: PeriodicInbox,
  receive: (page: PeriodicInbox | null) => void,
  visibility: EventTarget & { readonly hidden: boolean } = document
) {
  let latest = initial;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: AbortController | null = null;
  function pause() {
    clearTimeout(timer);
    active?.abort();
    active = null;
  }
  async function poll() {
    if (visibility.hidden || active) {
      return;
    }
    const controller = new AbortController();
    active = controller;
    let page: PeriodicInbox | null = null;
    try {
      page = await loadPeriodicInbox(
        null,
        AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])
      );
    } catch {
      // A failed background read must leave the last confirmed page usable.
    }
    if (active !== controller || visibility.hidden) {
      return;
    }
    active = null;
    latest = page ?? latest;
    timer = setTimeout(poll, inboxDelay(latest));
    receive(page);
  }
  function changed() {
    pause();
    if (!visibility.hidden) {
      void poll();
    }
  }
  if (!visibility.hidden) {
    timer = setTimeout(poll, inboxDelay(initial));
  }
  visibility.addEventListener("visibilitychange", changed);
  return () => {
    visibility.removeEventListener("visibilitychange", changed);
    pause();
  };
}

export function planDraft(
  cadence: PeriodicCadence,
  plans: PeriodicPlan[]
): SavePeriodicPlan {
  const current = plans.find((plan) => plan.cadence === cadence);
  return {
    cadence,
    enabled: current?.enabled ?? false,
    alertMode: current?.alertMode ?? "all",
    expectedRevision: current?.revision ?? null,
  };
}

// A general inbox query, a question and a multi-plan request are all read-only.
// Only a single explicit request may prepare a draft, never submit it.
const commandPattern =
  /^(?:请(?:帮我)?|帮我)?(?<action>开启|打开|启用|恢复|设置|订阅|关闭|停用|暂停|取消)?(?:我的)?(?<label>(?:每日|每天|日度|每周|每月|周度|月度)复盘|日报)(?:提醒)?(?:[,，]?(?<mode>全部提醒|仅原则偏差|只提醒原则偏差|仅提醒原则偏差|只有原则偏差才提醒))?[。!！]?$/u;
const stop = /^(?:关闭|停用|暂停|取消)$/u;
const spaces = /[ \t　]+/gu;

function commandCadence(label: string): PeriodicCadence {
  if (label.includes("周")) {
    return "weekly";
  }
  return label.includes("月") ? "monthly" : "daily";
}

export function commandDraft(
  command: string,
  plans: PeriodicPlan[]
): SavePeriodicPlan | null {
  const groups = commandPattern.exec(
    command.trim().replace(spaces, "")
  )?.groups;
  if (!groups?.label) {
    return null;
  }
  const { label, action, mode } = groups;
  const enabled = !stop.test(action ?? "");
  if (!enabled && mode) {
    return null;
  }
  const result = planDraft(commandCadence(label), plans);
  if (mode) {
    result.alertMode = mode === "全部提醒" ? "all" : "deviations";
  }
  return { ...result, enabled };
}

export function planChanged(draft: SavePeriodicPlan, plans: PeriodicPlan[]) {
  const current = planDraft(draft.cadence, plans);
  return (
    current.expectedRevision === draft.expectedRevision &&
    (current.enabled !== draft.enabled ||
      (draft.enabled && current.alertMode !== draft.alertMode))
  );
}

export function updatePlan(
  inbox: PeriodicInbox,
  plan: PeriodicPlan
): PeriodicInbox {
  return {
    ...inbox,
    plans: [...inbox.plans.filter((old) => old.cadence !== plan.cadence), plan],
  };
}

export function applyRead(
  inbox: PeriodicInbox,
  receipt: PeriodicEdition
): PeriodicInbox {
  const original = inbox.items.find((item) => item.id === receipt.id);
  if (
    !original ||
    original.revision !== receipt.revision ||
    original.readAt ||
    !receipt.readAt
  ) {
    return inbox;
  }
  return {
    ...inbox,
    unread: original.alert ? Math.max(0, inbox.unread - 1) : inbox.unread,
    items: inbox.items.map((item) =>
      item.id === original.id ? receipt : item
    ),
  };
}

export const reviewTopics = ["收益归因", "交易频率", "原则偏差"] as const;

export function followUp(item: PeriodicEdition, topic: string) {
  if (
    item.body.kind !== "ready" ||
    !reviewTopics.some((label) => label === topic)
  ) {
    return null;
  }
  const period =
    item.start === item.end ? item.start : `${item.start}到${item.end}`;
  return {
    month: item.end.slice(0, 7),
    question: `${period}的${topic}`,
  };
}
