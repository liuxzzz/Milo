import { assertOwnerRequest, ledgerJson } from "@/server/ledger-access";
import {
  issuerThesisErrorResponse,
  loadThesisIssuers,
} from "@/server/services/issuer-theses";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    assertOwnerRequest(request);
    const page = await loadThesisIssuers(new URL(request.url).searchParams);
    return ledgerJson(page);
  } catch (error) {
    return issuerThesisErrorResponse(error);
  }
}
