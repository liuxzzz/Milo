import { assertOwnerRequest, ledgerJson } from "@/server/ledger-access";
import {
  loadFilingInbox,
  updateFilingRead,
} from "@/server/services/filing-inbox";
import {
  mandateErrorResponse,
  readMandateBody,
} from "@/server/services/mandates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    assertOwnerRequest(request);
    return ledgerJson(await loadFilingInbox(new URL(request.url).searchParams));
  } catch (error) {
    return mandateErrorResponse(error);
  }
}

export async function PATCH(request: Request) {
  try {
    assertOwnerRequest(request, true);
    return ledgerJson(await updateFilingRead(await readMandateBody(request)));
  } catch (error) {
    return mandateErrorResponse(error);
  }
}
