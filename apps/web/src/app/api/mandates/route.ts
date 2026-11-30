import { assertOwnerRequest } from "@/server/ledger-access";
import { mandateJson } from "@/server/mandate-response";
import {
  createMandate,
  listMandates,
  mandateErrorResponse,
  readMandateBody,
} from "@/server/services/mandates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    await assertOwnerRequest(request);
    return mandateJson(request, await listMandates());
  } catch (error) {
    return mandateErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    await assertOwnerRequest(request, true);
    return mandateJson(
      request,
      await createMandate(await readMandateBody(request)),
      201
    );
  } catch (error) {
    return mandateErrorResponse(error);
  }
}
