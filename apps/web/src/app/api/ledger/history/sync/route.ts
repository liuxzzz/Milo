import {
  assertOwnerRequest,
  ledgerErrorResponse,
  ledgerJson,
} from "@/server/ledger-access";
import {
  loadHistoryProgress,
  startHistoryRange,
  stopHistoryRange,
} from "@/server/services/history-sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    assertOwnerRequest(request);
    return ledgerJson(await loadHistoryProgress(request));
  } catch (error) {
    return ledgerErrorResponse(error);
  }
}
export async function PUT(request: Request) {
  try {
    assertOwnerRequest(request, true);
    return ledgerJson(await startHistoryRange(request));
  } catch (error) {
    return ledgerErrorResponse(error);
  }
}
export async function PATCH(request: Request) {
  try {
    assertOwnerRequest(request, true);
    return ledgerJson(await stopHistoryRange(request));
  } catch (error) {
    return ledgerErrorResponse(error);
  }
}
