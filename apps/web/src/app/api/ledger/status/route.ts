import {
  assertOwnerRequest,
  ledgerErrorResponse,
  ledgerJson,
} from "@/server/ledger-access";
import { loadLedgerStatus } from "@/server/services/ledger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    assertOwnerRequest(request);
    return ledgerJson(await loadLedgerStatus());
  } catch (error) {
    return ledgerErrorResponse(error);
  }
}
