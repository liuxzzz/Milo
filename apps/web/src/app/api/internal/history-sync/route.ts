import { authorizedAgent } from "@/server/internal-auth";
import { ledgerErrorResponse, ledgerJson } from "@/server/ledger-access";
import { runHistoryStep } from "@/server/services/history-sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  if (!authorizedAgent(request)) {
    return ledgerJson({ status: "unavailable" }, 403);
  }
  try {
    await runHistoryStep(request);
    return ledgerJson({ status: "checked" });
  } catch (error) {
    return ledgerErrorResponse(error);
  }
}
