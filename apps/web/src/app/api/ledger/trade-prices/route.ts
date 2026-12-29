import {
  assertOwnerRequest,
  ledgerErrorResponse,
  ledgerJson,
} from "@/server/ledger-access";
import {
  readTradePrices,
  updateTradePrices,
} from "@/server/services/trade-prices";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    assertOwnerRequest(request);
    return ledgerJson(await readTradePrices(new URL(request.url).searchParams));
  } catch (error) {
    return ledgerErrorResponse(error);
  }
}
export async function PUT(request: Request) {
  try {
    assertOwnerRequest(request, true);
    return ledgerJson(await updateTradePrices(request));
  } catch (error) {
    return ledgerErrorResponse(error);
  }
}
