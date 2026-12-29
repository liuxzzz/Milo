import "server-only";
import { csvMaxBytes } from "@milo/contracts";
import { LedgerHttpError } from "./ledger-access";

// Quoting a CSV in JSON can double its size. The CSV parser also checks
// the decoded byte length, row count and column values before any write.
export const csvRequestLimit = csvMaxBytes * 2 + 1024;

async function rejectLargeBody(
  reader: ReadableStreamDefaultReader<Uint8Array>
) {
  try {
    await reader.cancel();
  } catch {
    // A disconnected or errored stream must not mask the original 413.
  }
  // Existing clients also expect this code for non-chat requests.
  throw new LedgerHttpError(
    413,
    "chat_too_large",
    "提交内容过大，请缩短后重试。"
  );
}

// Each caller supplies its own byte budget and validates the decoded value.
// A missing or understated length never bypasses streaming enforcement.
export async function readBoundedJson(
  request: Request,
  limit: number
): Promise<unknown> {
  const type = request.headers.get("content-type")?.split(";")[0]?.trim();
  if (type?.toLowerCase() !== "application/json") {
    throw new LedgerHttpError(415, "json_required", "请使用 JSON 提交。");
  }
  const reader = request.body?.getReader();
  if (!reader) {
    throw new LedgerHttpError(400, "empty_request", "提交内容为空。");
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    if (Number(request.headers.get("content-length")) > limit) {
      await rejectLargeBody(reader);
    }
    for (
      let part = await reader.read();
      !part.done;
      // biome-ignore lint/performance/noAwaitInLoops: Check each chunk before reading another.
      part = await reader.read()
    ) {
      size += part.value.byteLength;
      if (size > limit) {
        await rejectLargeBody(reader);
      }
      chunks.push(part.value);
    }
  } catch (error) {
    if (error instanceof LedgerHttpError) {
      throw error;
    }
    // biome-ignore lint/style/useErrorCause: A failed upload can contain private transport diagnostics.
    throw new LedgerHttpError(400, "invalid_body", "未能读取完整的提交内容。");
  } finally {
    reader.releaseLock();
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(
      Buffer.concat(chunks, size)
    );
    return JSON.parse(text);
  } catch {
    // Never return a parser error containing part of a credential or record.
    // Undefined is not valid JSON and fails each caller's input schema.
  }
}

// Covers a 2,000-character question and a 2,000-character rationale even
// when each UTF-16 code unit is encoded as a six-byte JSON escape.
export async function readResearchJson(request: Request) {
  const body = await readBoundedJson(request, 32 * 1024);
  if (body === undefined) {
    throw new LedgerHttpError(400, "invalid_json", "请提交有效的 JSON。");
  }
  return body;
}
