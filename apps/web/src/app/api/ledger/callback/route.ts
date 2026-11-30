import {
  assertLocalLedgerRequest,
  ledgerErrorResponse,
} from "@/server/ledger-access";
import {
  finishLedgerOAuth,
  ledgerOAuthErrorRedirect,
} from "@/server/ledger-oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  try {
    assertLocalLedgerRequest(request);
  } catch (error) {
    return ledgerErrorResponse(error);
  }
  try {
    return await finishLedgerOAuth(request);
  } catch {
    return ledgerOAuthErrorRedirect(request);
  }
}
