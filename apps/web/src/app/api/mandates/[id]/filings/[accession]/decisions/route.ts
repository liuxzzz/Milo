import { assertOwnerRequest, ledgerJson } from "@/server/ledger-access";
import { readResearchJson } from "@/server/request-body";
import { addFilingDecision } from "@/server/services/filing-decisions";
import { mandateErrorResponse } from "@/server/services/mandates";
export const runtime = "nodejs";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string; accession: string }> }
) {
  try {
    assertOwnerRequest(request, true);
    const { id, accession } = await context.params;
    return ledgerJson(
      await addFilingDecision(id, accession, await readResearchJson(request)),
      201
    );
  } catch (error) {
    return mandateErrorResponse(error);
  }
}
