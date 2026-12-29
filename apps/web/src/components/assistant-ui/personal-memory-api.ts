import {
  type InvestmentPreferences,
  type InvestmentProfileSnapshot,
  investmentProfileSchema,
  investmentRules,
  type ProfileCheck,
  profileCheckRequestSchema,
  profileCheckSchema,
  saveInvestmentProfileSchema,
} from "@milo/contracts";
import { Decimal, holdingLimitPercent } from "@milo/domain";

const url = "/api/investment-profile";
const operation = {
  GET: "读取个人记忆",
  PUT: "保存个人记忆",
  POST: "核对持仓上限",
};
type Method = keyof typeof operation;
const unconfirmed =
  "暂时无法确认保存结果。请载入最新版核对，载入会替换当前草稿。";
const invalidSnapshot = "个人记忆或版本信息不完整，请重新载入。";
const invalidCheck = "核对结果与所选原则不一致或数据不完整，请重新载入后核对。";

export class MemoryConflict extends Error {
  constructor() {
    super(
      "个人记忆已在其他窗口或设备更新。请载入最新版再操作，载入会替换当前草稿。"
    );
    this.name = "MemoryConflict";
  }
}

function interrupted(method: Method, signal: AbortSignal, received: boolean) {
  if (received && !signal.aborted) {
    return new Error(
      method === "PUT" ? unconfirmed : "本机返回的数据无法读取，请稍后重试。"
    );
  }
  const reason =
    signal.reason instanceof DOMException &&
    signal.reason.name === "TimeoutError"
      ? "超时"
      : "中断";
  return new Error(
    `${operation[method]}${reason}。${method === "PUT" ? unconfirmed : "请稍后重试。"}`
  );
}

function failure(method: Method, status: number) {
  if (status === 409) {
    return new MemoryConflict();
  }
  if (status === 401 || status === 403) {
    return new Error("请从本机或已授权的手机打开 Milo。");
  }
  if (method === "POST" && (status === 400 || status === 404)) {
    return new Error(
      "请载入最新版，选择一条已保存且明确写有单项持仓上限的原则。"
    );
  }
  if (method === "PUT" && status === 400) {
    return new Error("请检查个人记忆的内容与长度。");
  }
  return new Error(
    method === "PUT"
      ? unconfirmed
      : `${operation[method]}失败，请检查本机服务后重试。`
  );
}

async function request(
  method: Method,
  signal: AbortSignal,
  body?: unknown
): Promise<unknown> {
  let response: Response | undefined;
  try {
    signal.throwIfAborted();
    response = await fetch(method === "POST" ? `${url}/check` : url, {
      method,
      signal,
      redirect: "error",
      cache: "no-store",
      ...(body === undefined
        ? {}
        : {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }),
    });
    signal.throwIfAborted();
    if (response.ok) {
      const data: unknown = await response.json();
      signal.throwIfAborted();
      return data;
    }
  } catch {
    // biome-ignore lint/style/useErrorCause: Transport and JSON errors can contain private profile text.
    throw interrupted(method, signal, response !== undefined);
  }
  throw failure(method, response.status);
}

// A non-empty profile always has a revision. Clearing retains the new
// revision to prevent an older editor from restoring the removed text.
function readSnapshot(
  value: unknown,
  message = invalidSnapshot
): InvestmentProfileSnapshot {
  const snapshot = investmentProfileSchema.safeParse(value).data;
  if (!snapshot || (snapshot.profile && !snapshot.revision)) {
    throw new Error(message);
  }
  return snapshot;
}

export async function loadMemory(
  signal: AbortSignal
): Promise<InvestmentProfileSnapshot> {
  return readSnapshot(await request("GET", signal));
}

export async function saveMemory(
  snapshot: InvestmentProfileSnapshot,
  profile: InvestmentPreferences | null,
  signal: AbortSignal
): Promise<InvestmentProfileSnapshot> {
  const { revision } = readSnapshot(snapshot);
  const input = saveInvestmentProfileSchema.safeParse({
    expectedRevision: revision,
    profile,
  });
  if (!input.success) {
    throw new Error("请检查个人记忆的内容与长度。");
  }
  const saved = readSnapshot(
    await request("PUT", signal, input.data),
    unconfirmed
  );
  if (
    !saved.revision ||
    saved.revision.toLowerCase() === revision?.toLowerCase() ||
    saved.profile?.goal !== input.data.profile?.goal ||
    saved.profile?.riskPreference !== input.data.profile?.riskPreference ||
    saved.profile?.horizon !== input.data.profile?.horizon ||
    saved.profile?.criteria !== input.data.profile?.criteria
  ) {
    throw new Error(unconfirmed);
  }
  return saved;
}

export async function checkMemory(
  snapshot: InvestmentProfileSnapshot,
  number: number,
  signal: AbortSignal
): Promise<ProfileCheck> {
  const { revision, profile } = readSnapshot(snapshot);
  const input = profileCheckRequestSchema.safeParse({
    expectedRevision: revision,
    number,
  });
  const rule = investmentRules(profile)[number - 1];
  if (!(input.success && rule)) {
    throw new Error("请先选择一条已保存的投资原则。");
  }
  const limit = holdingLimitPercent(rule);
  if (!limit) {
    throw new Error("这条原则没有明确的单项持仓上限。");
  }
  // The server resolves the rule again. Only the revision and ordinal travel.
  const result = profileCheckSchema.safeParse(
    await request("POST", signal, input.data)
  ).data;
  if (
    !result ||
    result.expectedRevision !== input.data.expectedRevision ||
    result.number !== number ||
    !new Decimal(result.limit).eq(limit)
  ) {
    throw new Error(invalidCheck);
  }
  return result;
}
