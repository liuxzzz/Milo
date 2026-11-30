import {
  assertOwnerRequest,
  ledgerErrorResponse,
  ledgerJson,
} from "@/server/ledger-access";
import { importHoldings } from "@/server/services/ledger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    assertOwnerRequest(request, true);
    return ledgerJson(await importHoldings());
  } catch (error) {
    return ledgerErrorResponse(error);
  }
}
