import { assertOwnerRequest, ledgerJson } from "@/server/ledger-access";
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
    return ledgerJson(await changeMandate(id, await readMandateBody(request)));
  } catch (error) {
    return mandateErrorResponse(error);
  }
}
