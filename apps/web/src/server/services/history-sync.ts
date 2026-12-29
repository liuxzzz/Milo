import "server-only";
import { isDeepStrictEqual } from "node:util";
import { fetchThsMonth } from "@milo/connectors/ledger";
import {
  type HistoryFailure,
  type HistoryPlan,
  type HistorySelection,
  historyProgressSchema,
  historySelectionSchema,
  historyStepSchema,
  startHistorySyncSchema,
  stopHistorySyncSchema,
  type ThsMonth,
} from "@milo/contracts";
import { historySyncRepository } from "@milo/db";
import { planHistorySync, syncToday } from "@milo/domain";
import { agentToken } from "../internal-auth";
import { LedgerHttpError } from "../ledger-access";
import { readBoundedJson } from "../request-body";
import { businessDatabase } from "./database";
import { withLedgerAuthorization } from "./ledger";
import { listHistory } from "./ledger-history";

function invalid() {
  return new LedgerHttpError(
    400,
    "invalid_history_range",
    "请选择连续的 1 至 13 个月，最晚可选本月。"
  );
}
function changed() {
  return new LedgerHttpError(
    409,
    "history_sync_changed",
    "月份、月报或进度已经变化，请重新核对。"
  );
}
async function preview(selection: HistorySelection, now: Date) {
  const plan = planHistorySync(selection, await listHistory(), now);
  if (!plan) {
    throw invalid();
  }
  return plan;
}
export async function loadHistoryProgress(request: Request) {
  const params = new URL(request.url).searchParams;
  const now = new Date();
  let plan: HistoryPlan | null = null;
  if (params.size) {
    const selection = historySelectionSchema.safeParse(
      Object.fromEntries(params)
    );
    if (!selection.success || params.size !== 2) {
      throw invalid();
    }
    plan = await preview(selection.data, now);
  }
  return historyProgressSchema.parse({
    today: syncToday(now),
    plan,
    job: await historySyncRepository(businessDatabase()).read(),
  });
}
export async function startHistoryRange(request: Request) {
  const parsed = startHistorySyncSchema.safeParse(
    await readBoundedJson(request, 8192)
  );
  if (!parsed.success) {
    throw invalid();
  }
  if (!agentToken()) {
    throw new LedgerHttpError(
      503,
      "missing_agent_token",
      "请先配置本机服务的连接密钥。"
    );
  }
  const now = new Date();
  const { plan } = parsed.data;
  const checked = await preview({ first: plan.first, last: plan.last }, now);
  if (!isDeepStrictEqual(plan, checked)) {
    throw changed();
  }
  request.signal.throwIfAborted();
  const saved = await historySyncRepository(businessDatabase()).start(
    parsed.data,
    now
  );
  if (!saved) {
    throw changed();
  }
  return saved;
}
export async function stopHistoryRange(request: Request) {
  const parsed = stopHistorySyncSchema.safeParse(
    await readBoundedJson(request, 512)
  );
  if (!parsed.success) {
    throw invalid();
  }
  const saved = await historySyncRepository(businessDatabase()).stop(
    parsed.data.id
  );
  if (!saved) {
    throw changed();
  }
  return saved;
}
function reason(error: unknown): HistoryFailure {
  if (error instanceof LedgerHttpError) {
    if (error.code === "ledger_unauthorized") {
      return "authorization";
    }
    if (error.reason) {
      return error.reason;
    }
  }
  return "unavailable";
}

// Only a confirmed job ID can enter. The DB supplies the selected month and
// original cutoff even when a delayed step crosses midnight in Shanghai.
export async function runHistoryStep(request: Request) {
  const parsed = historyStepSchema.safeParse(
    await readBoundedJson(request, 512)
  );
  if (!parsed.success) {
    throw invalid();
  }
  const repo = historySyncRepository(businessDatabase());
  const work = await repo.claim(parsed.data.id, new Date());
  if (!work) {
    return;
  }
  const { month, through } = work.entry;
  const cutoff = new Date(`${through}T12:00:00+08:00`);
  let outcome: { data: ThsMonth } | { failure: HistoryFailure };
  try {
    const data = await withLedgerAuthorization(
      (token) => fetchThsMonth(token, month, cutoff),
      "月报"
    );
    outcome = { data };
  } catch (error) {
    outcome = { failure: reason(error) };
  }
  await repo.finish(work, outcome, new Date());
}
