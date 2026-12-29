import "server-only";
import {
  investmentRules,
  profileCheckRequestSchema,
  profileCheckSchema,
  saveInvestmentProfileSchema,
} from "@milo/contracts";
import {
  createLedgerRepository,
  readInvestmentProfile,
  saveInvestmentProfile,
} from "@milo/db";
import { checkHoldingLimit } from "@milo/domain";
import { readBoundedJson } from "../agent-client/chat";
import { LedgerHttpError, ledgerJson } from "../ledger-access";
import { businessDatabase } from "./database";

export function loadProfile() {
  return readInvestmentProfile(businessDatabase());
}

export async function updateProfile(request: Request) {
  const body = await readBoundedJson(request, 16_384);
  const input = saveInvestmentProfileSchema.safeParse(body);
  if (!input.success) {
    throw new LedgerHttpError(
      400,
      "invalid_profile",
      "投资目标、期限和风险偏好各限一项，每项最多 240 字。投资原则合计最多 2000 字。"
    );
  }
  const saved = await saveInvestmentProfile(businessDatabase(), input.data);
  if (!saved) {
    throw conflict();
  }
  return saved;
}

function conflict() {
  return new LedgerHttpError(
    409,
    "profile_changed",
    "另一处已更新个人记忆。请载入最新版再操作。"
  );
}

// A row number only has meaning at a particular revision. Never accept a
// client-supplied limit, position or account as a saved investment rule.
export async function checkProfileRule(request: Request) {
  const input = profileCheckRequestSchema.safeParse(
    await readBoundedJson(request, 1024)
  );
  if (!input.success) {
    throw new LedgerHttpError(
      400,
      "invalid_rule",
      "请从个人记忆选择一条原则。"
    );
  }
  const { expectedRevision, number } = input.data;
  return businessDatabase().transaction(
    async (tx) => {
      const { profile, revision } = await readInvestmentProfile(tx);
      if (revision !== expectedRevision) {
        throw conflict();
      }
      const rule = investmentRules(profile)[number - 1];
      if (!rule) {
        throw new LedgerHttpError(404, "missing_rule", "这条原则不存在。");
      }
      const snapshot = await createLedgerRepository(tx).listAccounts("local");
      const checked = checkHoldingLimit(snapshot, rule);
      if (!checked) {
        throw new LedgerHttpError(
          400,
          "unsupported_rule",
          "这条原则没有明确的单项持仓上限。"
        );
      }
      return profileCheckSchema.parse({
        ...input.data,
        ...checked,
        importedAt: snapshot.source === "ths" ? snapshot.importedAt : null,
      });
    },
    { isolationLevel: "repeatable read", accessMode: "read only" }
  );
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
