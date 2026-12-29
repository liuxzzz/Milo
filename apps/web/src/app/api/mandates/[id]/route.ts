import { assertOwnerRequest } from "@/server/ledger-access";
import { mandateJson } from "@/server/mandate-response";
import { readResearchJson } from "@/server/request-body";
import {
  changeMandate,
  mandateErrorResponse,
} from "@/server/services/mandates";

export const runtime = "nodejs";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    assertOwnerRequest(request, true);
    const { id } = await context.params;
    const { mandate, action } = await changeMandate(
      id,
      await readResearchJson(request)
    );
    return mandateJson(request, { mandate }, 200, action);
  } catch (error) {
    return mandateErrorResponse(error);
  }
}
