import { assertOwnerRequest, ledgerJson } from "@/server/ledger-access";
import {
  changePeriodicPlan,
  loadPeriodicInbox,
  periodicErrorResponse,
  readPeriodicEdition,
} from "@/server/services/periodic-reviews";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    assertOwnerRequest(request);
    return ledgerJson(await loadPeriodicInbox(request));
  } catch (error) {
    return periodicErrorResponse(error);
  }
}

export async function PUT(request: Request) {
  try {
    assertOwnerRequest(request, true);
    return ledgerJson(await changePeriodicPlan(request));
  } catch (error) {
    return periodicErrorResponse(error);
  }
}

export async function PATCH(request: Request) {
  try {
    assertOwnerRequest(request, true);
    return ledgerJson(await readPeriodicEdition(request));
  } catch (error) {
    return periodicErrorResponse(error);
  }
}
