import { assertOwnerRequest, ledgerJson } from "@/server/ledger-access";
import {
  changeHoldingWatch,
  loadHoldingInbox,
  periodicErrorResponse,
  readHoldingAlert,
} from "@/server/services/periodic-reviews";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  try {
    assertOwnerRequest(request);
    return ledgerJson(await loadHoldingInbox(request));
  } catch (error) {
    return periodicErrorResponse(error);
  }
}
export async function PUT(request: Request) {
  try {
    assertOwnerRequest(request, true);
    return ledgerJson(await changeHoldingWatch(request));
  } catch (error) {
    return periodicErrorResponse(error);
  }
}
export async function PATCH(request: Request) {
  try {
    assertOwnerRequest(request, true);
    return ledgerJson(await readHoldingAlert(request));
  } catch (error) {
    return periodicErrorResponse(error);
  }
}
