import {
  assertOwnerRequest,
  ledgerErrorResponse,
  ledgerJson,
} from "@/server/ledger-access";
import { listHistory, syncHistory } from "@/server/services/ledger-history";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    assertOwnerRequest(request);
    return ledgerJson(await listHistory());
  } catch (error) {
    return ledgerErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    assertOwnerRequest(request, true);
    return ledgerJson(await syncHistory(request));
  } catch (error) {
    return ledgerErrorResponse(error);
  }
}
