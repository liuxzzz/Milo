import { assertOwnerRequest } from "@/server/ledger-access";
import { mandateJson } from "@/server/mandate-response";
import {
  changeMandate,
  mandateErrorResponse,
  readMandateBody,
} from "@/server/services/mandates";

export const runtime = "nodejs";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await assertOwnerRequest(request, true);
    const { id } = await context.params;
    const { mandate, action } = await changeMandate(
      id,
      await readMandateBody(request)
    );
    return mandateJson(request, { mandate }, 200, action);
  } catch (error) {
    return mandateErrorResponse(error);
  }
}
