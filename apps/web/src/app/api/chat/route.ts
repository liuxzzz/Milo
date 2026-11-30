import { sendOwnerChat } from "@/server/agent-client/chat";
import {
  assertOwnerRequest,
  LedgerHttpError,
  ledgerJson,
} from "@/server/ledger-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    assertOwnerRequest(request, true);
    return ledgerJson(await sendOwnerChat(request));
  } catch (error) {
    if (error instanceof LedgerHttpError) {
      return ledgerJson(
        { error: error.message, code: error.code },
        error.status
      );
    }
    return ledgerJson(
      { error: "暂时无法取得对话回复，请重试。", code: "chat_unavailable" },
      503
    );
  }
}
