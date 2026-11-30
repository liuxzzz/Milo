import "server-only";
import {
  issuerKeySchema,
  issuerThesisDirectoryCursorSchema,
  issuerThesisDirectorySchema,
  saveIssuerThesisSchema,
} from "@milo/contracts";
import {
  IssuerThesisConflictError,
  listIssuerThesisHistory,
  listThesisIssuers,
  saveIssuerThesis,
} from "@milo/db";
import { LedgerHttpError, ledgerJson } from "../ledger-access";
import { businessDatabase } from "./database";

interface IssuerParams {
  issuerId: string;
  source: string;
}

function parseIssuer(params: IssuerParams) {
  const key = issuerKeySchema.safeParse(params);
  if (!key.success) {
    throw new LedgerHttpError(
      400,
      "invalid_issuer",
      "请选择有效的披露来源和公司。"
    );
  }
  return key.data;
}

function cursorValue(search: URLSearchParams) {
  const values = search.getAll("before");
  if (values.length > 1) {
    throw invalidCursor();
  }
  return values[0];
}

function invalidCursor() {
  return new LedgerHttpError(400, "invalid_cursor", "投资理由的分页位置无效。");
}

const positiveInteger = /^[1-9]\d{0,9}$/u;
function historyCursor(search: URLSearchParams) {
  const value = cursorValue(search);
  if (value === undefined) {
    return;
  }
  if (!positiveInteger.test(value) || Number(value) > 2_147_483_647) {
    throw invalidCursor();
  }
  return Number(value);
}

export async function loadThesisIssuers(search: URLSearchParams) {
  const value = cursorValue(search);
  const cursor = issuerThesisDirectoryCursorSchema.optional().safeParse(value);
  if (!cursor.success) {
    throw invalidCursor();
  }
  const page = await listThesisIssuers(businessDatabase(), cursor.data);
  return issuerThesisDirectorySchema.parse(page);
}

export function loadIssuerThesisHistory(
  params: IssuerParams,
  search: URLSearchParams
) {
  const key = parseIssuer(params);
  const before = historyCursor(search);
  return listIssuerThesisHistory(businessDatabase(), key, before);
}

export async function addIssuerThesis(params: IssuerParams, request: Request) {
  const key = parseIssuer(params);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    // biome-ignore lint/style/useErrorCause: JSON errors may include private thesis text.
    throw new LedgerHttpError(400, "invalid_json", "请提交有效的投资理由。");
  }
  const draft = saveIssuerThesisSchema.safeParse(body);
  if (!draft.success) {
    throw new LedgerHttpError(
      400,
      "invalid_thesis",
      "请核对投资理由、复查问题和当前版本。"
    );
  }
  const thesis = await saveIssuerThesis(businessDatabase(), key, draft.data);
  return { thesis };
}

export function issuerThesisErrorResponse(error: unknown) {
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
          message: "投资理由的版本或提交内容已变化。请查看最新版本后再保存。",
        },
      },
      409
    );
  }
  return ledgerJson(
    {
      error: {
        code: "storage_unavailable",
        message: "无法访问本机投资理由，请检查数据库服务和迁移。",
      },
    },
    503
  );
}
