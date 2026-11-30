import { assertOwnerRequest, ledgerJson } from "@/server/ledger-access";
import {
  addIssuerThesis,
  issuerThesisErrorResponse,
  loadIssuerThesisHistory,
} from "@/server/services/issuer-theses";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface ThesisRouteContext {
  params: Promise<{ source: string; issuerId: string }>;
}

export async function GET(request: Request, context: ThesisRouteContext) {
  try {
    assertOwnerRequest(request);
    return ledgerJson(
      await loadIssuerThesisHistory(
        await context.params,
        new URL(request.url).searchParams
      )
    );
  } catch (error) {
    return issuerThesisErrorResponse(error);
  }
}

export async function POST(request: Request, context: ThesisRouteContext) {
  try {
    assertOwnerRequest(request, true);
    return ledgerJson(
      await addIssuerThesis(await context.params, request),
      201
    );
  } catch (error) {
    return issuerThesisErrorResponse(error);
  }
}
