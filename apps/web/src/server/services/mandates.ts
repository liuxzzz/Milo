import "server-only";
import {
  createMandateSchema,
  enabledMandateSources,
  type Mandate,
  mandateIdSchema,
  patchMandateSchema,
} from "@milo/contracts";
import {
  createMandateRepository,
  IssuerThesisConflictError,
  MandateConflictError,
} from "@milo/db";
import { LedgerHttpError, ledgerJson } from "../ledger-access";
import { businessDatabase } from "./database";

function repository() {
  return createMandateRepository(businessDatabase());
}

export async function listMandates() {
  const enabledSources = enabledMandateSources(process.env.SEC_USER_AGENT);
  return {
    mandates: await repository().list(),
    workerConfigured: enabledSources.includes("sec"),
    enabledSources,
  };
}

export async function createMandate(body: unknown) {
  const input = createMandateSchema.safeParse(body);
  if (!input.success) {
    throw new LedgerHttpError(
      400,
      "invalid_mandate",
      "请选择支持的披露公司，并填写跟踪问题和检查频率。"
    );
  }
  return { mandate: await repository().create(input.data) };
}

export async function changeMandate(id: string, body: unknown) {
  const input = patchMandateSchema.safeParse(body);
  if (!(mandateIdSchema.safeParse(id).success && input.success)) {
    throw new LedgerHttpError(400, "invalid_mandate", "委托编号或操作无效。");
  }
  const repo = repository();
  const patch = input.data;
  let mandate: Mandate | null;
  switch (patch.action) {
    case "retry-check":
      mandate = await repo.retryCheck(
        id,
        patch.expectedNextCheckAt,
        enabledMandateSources(process.env.SEC_USER_AGENT)
      );
      break;
    case "revise-question":
      mandate = await repo.reviseQuestion(id, patch);
      break;
    default:
      mandate = await repo.change(id, patch.action);
  }
  if (!mandate) {
    throw new LedgerHttpError(404, "mandate_missing", "找不到这项委托。");
  }
  return { action: patch.action, mandate };
}

export async function readMandateBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    // biome-ignore lint/style/useErrorCause: Request content can include private financial information.
    throw new LedgerHttpError(
      400,
      "invalid_json",
      "请使用有效的 JSON 提交委托。"
    );
  }
}

export function mandateErrorResponse(error: unknown) {
  if (error instanceof LedgerHttpError) {
    return ledgerJson(
      { error: { code: error.code, message: error.message } },
      error.status
    );
  }
  if (error instanceof IssuerThesisConflictError) {
    return ledgerJson(
      {
        error: {
          code: error.code,
          message:
            "这家公司已有投资理由。请清空首次理由后沿用，或在「我的投资理由」中修订。",
        },
      },
      409
    );
  }
  if (error instanceof MandateConflictError) {
    return ledgerJson(
      { error: { code: error.code, message: error.message } },
      409
    );
  }
  return ledgerJson(
    {
      error: {
        code: "storage_unavailable",
        message: "无法访问本机委托，请确认数据库服务已启动并完成迁移。",
      },
    },
    503
  );
}
