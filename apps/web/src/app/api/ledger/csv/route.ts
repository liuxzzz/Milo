import {
  assertOwnerRequest,
  ledgerErrorResponse,
  ledgerJson,
} from "@/server/ledger-access";
import { importHoldingsCsv } from "@/server/services/ledger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    assertOwnerRequest(request, true);
    return ledgerJson(await importHoldingsCsv(request));
  } catch (error) {
    return ledgerErrorResponse(error);
  }
}
