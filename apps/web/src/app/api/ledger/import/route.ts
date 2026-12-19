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
    // Another tab may have switched to a local CSV since OAuth started.
    // Only an explicit import may replace that snapshot.
    const auto = new URL(request.url).searchParams.has("auto");
    return ledgerJson(await importHoldings(auto ? "unspecified" : "ths"));
  } catch (error) {
    return ledgerErrorResponse(error);
  }
}
