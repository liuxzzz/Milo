import "server-only";
import { saveInvestmentProfileSchema } from "@milo/contracts";
import { readInvestmentProfile, saveInvestmentProfile } from "@milo/db";
import { LedgerHttpError, ledgerJson } from "../ledger-access";
import { businessDatabase } from "./database";

export function loadProfile() {
  return readInvestmentProfile(businessDatabase());
}

export async function updateProfile(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    // biome-ignore lint/style/useErrorCause: The request body contains private content.
    throw new LedgerHttpError(400, "invalid_json", "请提交有效的投资原则。");
  }
  const input = saveInvestmentProfileSchema.safeParse(body);
  if (!input.success) {
    throw new LedgerHttpError(
      400,
      "invalid_profile",
      "投资期限最多 240 字，研究标准最多 2000 字。"
    );
  }
  const saved = await saveInvestmentProfile(businessDatabase(), input.data);
  if (!saved) {
    throw new LedgerHttpError(
      409,
      "profile_changed",
      "另一处已更新投资原则。请载入最新版再编辑。"
    );
  }
  return saved;
}

export function profileErrorResponse(error: unknown) {
  if (error instanceof LedgerHttpError) {
    return ledgerJson(
      { error: { code: error.code, message: error.message } },
      error.status
    );
  }
  return ledgerJson(
    {
      error: {
        code: "storage_unavailable",
        message: "无法访问本机投资原则，请检查数据库服务和迁移。",
      },
    },
    503
  );
}
