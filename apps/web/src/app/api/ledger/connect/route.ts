import {
  assertLocalLedgerRequest,
  ledgerErrorResponse,
} from "@/server/ledger-access";
import {
  ledgerOAuthErrorRedirect,
  startLedgerOAuth,
} from "@/server/ledger-oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  try {
    assertLocalLedgerRequest(request);
  } catch (error) {
    return ledgerErrorResponse(error);
  }
  if (request.headers.get("sec-fetch-site") === "cross-site") {
    return new Response(null, { status: 403 });
  }
  try {
    return await startLedgerOAuth(request);
  } catch {
    return ledgerOAuthErrorRedirect(request);
  }
}
