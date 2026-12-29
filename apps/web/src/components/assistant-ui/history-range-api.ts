import {
  type HistoryJob,
  type HistoryPlan,
  type HistoryProgress,
  type HistorySelection,
  historyGaps,
  historyJobSchema,
  historyProgressSchema,
  historySelectionSchema,
  startHistorySyncSchema,
} from "@milo/contracts";
import { planHistorySync } from "@milo/domain";
import { ledgerImportMessage } from "@/lib/ledger-sync";

const endpoint = "/api/ledger/history/sync";
const unavailable = "无法读取本机进度。请重新读取，核对后再操作。";
const uncertain = "未能确认操作结果。请重新读取进度，核对后再决定是否继续。";
const conflict = "月报或进度已变化，请重新读取后核对范围。";
export class RangeErrorMessage extends Error {}
export function inProgress(job: HistoryJob | null) {
  return job?.status === "waiting" || job?.status === "running";
}
export function precedingMonths(last: string, count: number) {
  const date = new Date(`${last}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() - count + 1);
  return date.toISOString().slice(0, 7);
}
export function failureText(job: HistoryJob) {
  if (!job.failure) {
    return "";
  }
  const target = historyGaps(job.plan)[job.completed]?.month;
  const tips = {
    authorization: "请返回月份选择，重新连接同花顺。",
    changed: "本机月报已更新。请重新核对范围。",
    interrupted: "连续两次读取中断，请检查主机服务后重试。",
  };
  const reason = job.failure;
  const message =
    reason === "authorization" ||
    reason === "changed" ||
    reason === "interrupted"
      ? tips[reason]
      : ledgerImportMessage("月报", reason);
  return `${target} 未完成。${message}`;
}
export type RangeRequest =
  | { kind: "load"; selection?: HistorySelection }
  | { kind: "start"; plan: HistoryPlan; expectedId: string | null }
  | { kind: "stop"; job: HistoryJob };

async function request(
  method: "GET" | "PUT" | "PATCH",
  signal: AbortSignal,
  suffix = "",
  body?: unknown
) {
  try {
    signal.throwIfAborted();
    const response = await fetch(endpoint + suffix, {
      method,
      cache: "no-store",
      redirect: "error",
      signal,
      ...(body === undefined
        ? {}
        : {
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
    });
    if (response.status === 409) {
      throw new RangeErrorMessage(conflict);
    }
    if (response.status === 400) {
      throw new RangeErrorMessage("请选择不晚于本月的连续 1 至 13 个月。");
    }
    if (response.status === 403) {
      throw new RangeErrorMessage("请从本机或已授权的手机打开 Milo。");
    }
    if (response.ok) {
      const data: unknown = await response.json();
      signal.throwIfAborted();
      return data;
    }
    if (method === "PUT" && response.status === 503) {
      const value: unknown = await response.json();
      if (
        value &&
        typeof value === "object" &&
        "error" in value &&
        value.error &&
        typeof value.error === "object" &&
        "code" in value.error &&
        value.error.code === "missing_agent_token"
      ) {
        throw new RangeErrorMessage(
          "请先在主机上配置 Web 和 Agent 之间的连接密钥。"
        );
      }
    }
  } catch (error) {
    if (error instanceof RangeErrorMessage) {
      throw error;
    }
  }
  throw new RangeErrorMessage(method === "GET" ? unavailable : uncertain);
}

function validPreview(data: HistoryProgress, selection?: HistorySelection) {
  if (!selection) {
    return data.plan === null;
  }
  if (!data.plan) {
    return false;
  }
  const rows = data.plan.entries.flatMap(({ month, stored }) =>
    stored ? [{ month, ...stored }] : []
  );
  const expected = planHistorySync(
    selection,
    rows,
    new Date(`${data.today}T12:00:00+08:00`)
  );
  return JSON.stringify(expected) === JSON.stringify(data.plan);
}
async function change(
  action: Exclude<RangeRequest, { kind: "load" }>,
  signal: AbortSignal
) {
  if (action.kind === "stop") {
    const original = historyJobSchema.parse(action.job);
    if (!inProgress(original)) {
      throw new RangeErrorMessage(conflict);
    }
    const value = await request("PATCH", signal, "", {
      id: original.id,
      confirm: true,
    });
    const saved = historyJobSchema.safeParse(value).data;
    if (
      !saved ||
      saved.id !== original.id ||
      saved.status !== "stopped" ||
      saved.completed < original.completed ||
      JSON.stringify(saved.plan) !== JSON.stringify(original.plan)
    ) {
      throw new RangeErrorMessage(uncertain);
    }
    return saved;
  }
  const draft = startHistorySyncSchema.parse({
    expectedId: action.expectedId,
    plan: action.plan,
    confirm: true,
  });
  const data = await request("PUT", signal, "", draft);
  const saved = historyJobSchema.safeParse(data).data;
  if (
    !saved ||
    saved.id === draft.expectedId ||
    saved.status !== "waiting" ||
    saved.completed !== 0 ||
    JSON.stringify(saved.plan) !== JSON.stringify(draft.plan)
  ) {
    throw new RangeErrorMessage(uncertain);
  }
  return saved;
}
export async function rangeAction(
  action: RangeRequest,
  signal: AbortSignal
): Promise<HistoryProgress> {
  const selection = action.kind === "load" ? action.selection : undefined;
  const suffix = selection
    ? `?${new URLSearchParams(historySelectionSchema.parse(selection)).toString()}`
    : "";
  const receipt = action.kind === "load" ? null : await change(action, signal);
  const result = historyProgressSchema.safeParse(
    await request("GET", signal, suffix)
  ).data;
  if (!(result && validPreview(result, selection))) {
    throw new RangeErrorMessage(receipt ? uncertain : unavailable);
  }
  if (
    receipt &&
    (receipt.id !== result.job?.id ||
      JSON.stringify(receipt.plan) !== JSON.stringify(result.job.plan) ||
      (receipt.status === "stopped" && result.job.status !== "stopped"))
  ) {
    throw new RangeErrorMessage(conflict);
  }
  return result;
}
