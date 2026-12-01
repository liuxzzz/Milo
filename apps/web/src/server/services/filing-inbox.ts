import "server-only";
import {
  type FilingInboxCursor,
  filingAnnouncementReceiptSchema,
  filingInboxCursorSchema,
  filingInboxCursorTokenSchema,
  filingInboxPageSchema,
  filingInboxScopeSchema,
  setFilingReadSchema,
} from "@milo/contracts";
import {
  acknowledgeFilingAnnouncement,
  listFilingInbox,
  setFilingRead,
} from "@milo/db";
import { LedgerHttpError } from "../ledger-access";
import { businessDatabase } from "./database";

export function encodeInboxCursor(cursor: FilingInboxCursor) {
  return Buffer.from(
    JSON.stringify(filingInboxCursorSchema.parse(cursor))
  ).toString("base64url");
}

function invalidCursor() {
  return new LedgerHttpError(
    400,
    "invalid_cursor",
    "披露收件箱的分页位置无效。"
  );
}

function decodeInboxCursor(token: string) {
  if (!filingInboxCursorTokenSchema.safeParse(token).success) {
    throw invalidCursor();
  }
  const bytes = Buffer.from(token, "base64url");
  if (bytes.toString("base64url") !== token) {
    throw invalidCursor();
  }
  try {
    const data: unknown = JSON.parse(bytes.toString("utf8"));
    const cursor = filingInboxCursorSchema.safeParse(data);
    if (cursor.success) {
      return cursor.data;
    }
  } catch {
    // Malformed JSON and invalid fields have the same client-facing error.
  }
  throw invalidCursor();
}

export function parseInboxQuery(search: URLSearchParams) {
  if (
    Array.from(search.keys()).some((key) => key !== "scope" && key !== "before")
  ) {
    throw new LedgerHttpError(
      400,
      "invalid_query",
      "披露收件箱的查询参数无效。"
    );
  }
  const scopes = search.getAll("scope");
  const scope = filingInboxScopeSchema.safeParse(scopes[0] ?? "unread");
  if (scopes.length > 1 || !scope.success) {
    throw new LedgerHttpError(400, "invalid_scope", "请选择未读或全部披露。");
  }
  const cursors = search.getAll("before");
  if (cursors.length > 1) {
    throw invalidCursor();
  }
  return {
    scope: scope.data,
    before: cursors[0] === undefined ? null : decodeInboxCursor(cursors[0]),
  };
}

export async function loadFilingInbox(search: URLSearchParams) {
  const { scope, before } = parseInboxQuery(search);
  const { entries, nextCursor } = await listFilingInbox(
    businessDatabase(),
    scope,
    before
  );
  return filingInboxPageSchema.parse({
    entries,
    nextCursor: nextCursor === null ? null : encodeInboxCursor(nextCursor),
  });
}

export async function updateFilingInbox(body: unknown) {
  const receipt = filingAnnouncementReceiptSchema.safeParse(body);
  if (receipt.success) {
    const saved = await acknowledgeFilingAnnouncement(
      businessDatabase(),
      receipt.data
    );
    if (!saved) {
      throw new LedgerHttpError(
        404,
        "missing_filing",
        "这项委托没有这份披露。"
      );
    }
    return saved;
  }
  const input = setFilingReadSchema.safeParse(body);
  if (!input.success) {
    throw new LedgerHttpError(
      400,
      "invalid_filing_read",
      "请核对委托编号、披露编号和已读状态。"
    );
  }
  const saved = await setFilingRead(businessDatabase(), input.data);
  if (!saved) {
    throw new LedgerHttpError(404, "missing_filing", "这项委托没有这份披露。");
  }
  return setFilingReadSchema.parse(saved);
}
