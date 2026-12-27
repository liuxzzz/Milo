import { assertOwnerRequest, ledgerJson } from "@/server/ledger-access";
import {
  loadPeriodicUnread,
  periodicErrorResponse,
} from "@/server/services/periodic-reviews";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    assertOwnerRequest(request);
    return ledgerJson(await loadPeriodicUnread());
  } catch (error) {
    return periodicErrorResponse(error);
  }
}
