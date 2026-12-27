import {
  type CreateMandate,
  createMandateSchema,
  type HoldingFilings,
  mandateQuestionHeaders,
  mandateResponseSchema,
} from "@milo/contracts";
import { issuerName, supportedIssuers } from "@milo/domain";
import type { HoldingMandateContext } from "@/components/mandate-form";

export const allFilings = "持仓财报";
export const holdingFilingQuestion = (rank: number) => `H${rank} 的财报`;
export const archiveQuestion = (number: number) =>
  `第${number}项委托的历史披露`;
export type FilingCompany = HoldingFilings["items"][number];
export type FilingDetail = NonNullable<HoldingFilings["detail"]>;
export type FilingArchive = NonNullable<HoldingFilings["archive"]>;

export function filingQuestions({
  archive,
  detail,
  items,
  rank,
}: HoldingFilings) {
  const navigation = archive ? ["刷新历史披露", "返回委托列表"] : ["刷新财报"];
  if (archive || detail || rank) {
    navigation.push("返回持仓财报");
  }
  if (rank) {
    navigation.push("返回分布");
  }
  const page = archive ?? detail;
  const size = archive?.entries.length ?? detail?.records.length ?? 0;
  if (page && page.offset > 0) {
    navigation.push("上一页");
  }
  if (page && page.offset + size < page.total) {
    navigation.push("下一页");
  }
  return {
    navigation,
    companies: page ? [] : items.map((_, i) => `F${i + 1}`),
    archives:
      detail?.records.flatMap(({ finding }, i) =>
        finding ? [archiveQuestion(detail.offset + i + 1)] : []
      ) ?? [],
  };
}

export function holdingMandateContext({
  issuer,
  symbols,
}: FilingCompany): HoldingMandateContext {
  return {
    issuer:
      supportedIssuers.find(
        (candidate) =>
          candidate.source === issuer.source &&
          candidate.issuerId === issuer.issuerId
      ) ?? null,
    symbol: symbols.join(" / "),
    name: issuerName(issuer),
  };
}

const unconfirmed =
  "暂时无法确认保存结果。请用相同内容重试，或返回后刷新财报核对。";

async function saveError(response: Response) {
  if (response.status === 400) {
    return "请检查跟踪公司、问题和频率。";
  }
  if (response.status === 403 || response.status === 401) {
    return "当前设备无法保存委托，请在运行 Milo 的电脑上核对访问权限。";
  }
  if (response.status === 409) {
    const body: unknown = await response.json();
    if (
      body &&
      typeof body === "object" &&
      "error" in body &&
      body.error &&
      typeof body.error === "object" &&
      "code" in body.error &&
      body.error.code === "thesis_conflict"
    ) {
      return "这家公司已有投资理由。请清空首次理由后沿用。";
    }
    return "委托记录已变化，请刷新财报核对后再试。";
  }
  return unconfirmed;
}

// The form owns its idempotency key. Never include a holding, account,
// previous decision or transcript in the mandate request.
export async function saveHoldingMandate(
  draft: CreateMandate,
  signal: AbortSignal
): Promise<{ name: string } | { error: string }> {
  const input = createMandateSchema.safeParse(draft);
  if (!input.success) {
    return { error: "请检查跟踪公司、问题和频率。" };
  }
  try {
    const response = await fetch("/api/mandates", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...mandateQuestionHeaders,
      },
      cache: "no-store",
      body: JSON.stringify(input.data),
      signal,
    });
    if (!response.ok) {
      return { error: await saveError(response) };
    }
    const saved = mandateResponseSchema.safeParse(await response.json()).data
      ?.mandate;
    if (
      !saved ||
      saved.source !== input.data.source ||
      saved.issuerId !== input.data.issuerId
    ) {
      return { error: unconfirmed };
    }
    return { name: issuerName(saved) };
  } catch {
    return { error: unconfirmed };
  }
}
