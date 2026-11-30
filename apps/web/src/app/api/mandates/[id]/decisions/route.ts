import { assertOwnerRequest, ledgerJson } from "@/server/ledger-access";
import { loadDecisionTimeline } from "@/server/services/filing-decisions";
import { mandateErrorResponse } from "@/server/services/mandates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    assertOwnerRequest(request);
    const { id } = await context.params;
    return ledgerJson(
      await loadDecisionTimeline(
        id,
        new URL(request.url).searchParams.get("before")
      )
    );
  } catch (error) {
    return mandateErrorResponse(error);
  }
}
