import { assertOwnerRequest } from "@/server/ledger-access";
import { mandateJson } from "@/server/mandate-response";
import { readResearchJson } from "@/server/request-body";
import {
  createMandate,
  listMandates,
  mandateErrorResponse,
} from "@/server/services/mandates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    assertOwnerRequest(request);
    return mandateJson(request, await listMandates());
  } catch (error) {
    return mandateErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    assertOwnerRequest(request, true);
    return mandateJson(
      request,
      await createMandate(await readResearchJson(request)),
      201
    );
  } catch (error) {
    return mandateErrorResponse(error);
  }
}
