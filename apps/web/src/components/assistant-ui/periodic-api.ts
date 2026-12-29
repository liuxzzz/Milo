import {
  type ChangeWatch,
  changeWatchSchema,
  type HoldingAlert,
  holdingAlertSchema,
  holdingInboxSchema,
  type PeriodicEdition,
  periodicEditionSchema,
  periodicInboxSchema,
  periodicPlanSchema,
  periodicUnreadSchema,
  readHoldingAlertSchema,
  readPeriodicEditionSchema,
  type SavePeriodicPlan,
  savePeriodicPlanSchema,
  watchStatusSchema,
} from "@milo/contracts";

const endpoint = "/api/periodic-reviews";
const invalid = "本机复盘记录不完整，请载入最新版。";
const uncertain = "暂时无法确认更新结果。请载入最新版核对，再决定是否修改。";
const conflict =
  "其他窗口或主机已更新记录。请载入最新版核对，载入会替换未确认的设置。";
type Method = "GET" | "PUT" | "PATCH";

export class PeriodicRequestError extends Error {}

function failure(method: Method, status?: number) {
  if (status === 401 || status === 403) {
    return new PeriodicRequestError("请从本机或已授权的设备打开定期复盘。");
  }
  if (status === 409) {
    return new PeriodicRequestError(conflict);
  }
  return new PeriodicRequestError(
    method === "GET" ? "暂时无法读取定期复盘，请稍后重试。" : uncertain
  );
}

async function request(
  method: Method,
  suffix: string,
  signal: AbortSignal,
  body?: unknown
): Promise<unknown> {
  let response: Response;
  try {
    signal.throwIfAborted();
    response = await fetch(endpoint + suffix, {
      method,
      cache: "no-store",
      redirect: "error",
      signal,
      ...(body === undefined
        ? {}
        : {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }),
    });
    signal.throwIfAborted();
    if (response.ok) {
      const result: unknown = await response.json();
      signal.throwIfAborted();
      return result;
    }
  } catch {
    // biome-ignore lint/style/useErrorCause: Transport and JSON errors can contain private report text.
    throw failure(method);
  }
  throw failure(method, response.status);
}

export async function loadPeriodicUnread(signal: AbortSignal) {
  const value = periodicUnreadSchema.safeParse(
    await request("GET", "/unread", signal)
  ).data;
  if (!value) {
    throw new PeriodicRequestError(invalid);
  }
  return value.unread;
}

export async function loadPeriodicInbox(
  before: string | null,
  signal: AbortSignal
) {
  if (!periodicInboxSchema.shape.before.safeParse(before).success) {
    throw new PeriodicRequestError(invalid);
  }
  const data = await request("GET", before ? `?before=${before}` : "", signal);
  const inbox = periodicInboxSchema.safeParse(data).data;
  if (!inbox || inbox.items.some((item) => item.id === before)) {
    throw new PeriodicRequestError(invalid);
  }
  return inbox;
}

export async function savePeriodicPlan(
  draft: SavePeriodicPlan,
  signal: AbortSignal
) {
  const input = savePeriodicPlanSchema.safeParse(draft).data;
  if (!input) {
    throw new PeriodicRequestError("请重新核对计划设置。");
  }
  const data = await request("PUT", "", signal, input);
  const saved = periodicPlanSchema.safeParse(data).data;
  if (
    !saved ||
    saved.cadence !== input.cadence ||
    saved.enabled !== input.enabled ||
    saved.alertMode !== input.alertMode ||
    saved.revision.toLowerCase() === input.expectedRevision?.toLowerCase()
  ) {
    throw new PeriodicRequestError(uncertain);
  }
  return saved;
}

export async function markPeriodicRead(
  item: PeriodicEdition,
  signal: AbortSignal
) {
  const original = periodicEditionSchema.safeParse(item).data;
  const input = readPeriodicEditionSchema.safeParse({
    id: item.id,
    revision: item.revision,
  }).data;
  if (!(input && original) || original.readAt !== null) {
    throw new PeriodicRequestError(invalid);
  }
  const data = await request("PATCH", "", signal, input);
  const saved = periodicEditionSchema.safeParse(data).data;
  // A read receipt may change readAt alone. In particular, a missing-data
  // notice cannot acknowledge a newly generated report for the same period.
  if (
    !saved?.readAt ||
    JSON.stringify({ ...saved, readAt: null }) !== JSON.stringify(original)
  ) {
    throw new PeriodicRequestError(uncertain);
  }
  return saved;
}

export async function loadHoldingInbox(
  before: string | null,
  signal: AbortSignal
) {
  if (
    before !== null &&
    !readHoldingAlertSchema.shape.id.safeParse(before).success
  ) {
    throw new PeriodicRequestError(invalid);
  }
  const suffix = before ? `/holdings?before=${before}` : "/holdings";
  const data = await request("GET", suffix, signal);
  const saved = holdingInboxSchema.safeParse(data).data;
  if (!saved || saved.items.some((item) => item.id === before)) {
    throw new PeriodicRequestError(invalid);
  }
  return saved;
}
export async function saveHoldingWatch(
  input: ChangeWatch,
  signal: AbortSignal
) {
  const draft = changeWatchSchema.safeParse(input).data;
  if (!draft) {
    throw new PeriodicRequestError(invalid);
  }
  const data = await request("PUT", "/holdings", signal, draft);
  const saved = watchStatusSchema.safeParse(data).data;
  if (
    !saved?.revision ||
    saved.revision.toLowerCase() === draft.expectedRevision?.toLowerCase() ||
    saved.enabled !== draft.enabled
  ) {
    throw new PeriodicRequestError(uncertain);
  }
  return saved;
}
export async function markHoldingRead(item: HoldingAlert, signal: AbortSignal) {
  const original = holdingAlertSchema.safeParse(item).data;
  if (!original || original.readAt !== null) {
    throw new PeriodicRequestError(invalid);
  }
  const data = await request("PATCH", "/holdings", signal, { id: original.id });
  const saved = holdingAlertSchema.safeParse(data).data;
  if (
    !saved?.readAt ||
    JSON.stringify({ ...saved, readAt: null }) !== JSON.stringify(original)
  ) {
    throw new PeriodicRequestError(uncertain);
  }
  return saved;
}
