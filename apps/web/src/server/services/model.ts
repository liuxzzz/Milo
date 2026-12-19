import "server-only";
import { modelErrorMessage } from "@milo/contracts";
import { sendModelRequest } from "../agent-client/model";
import {
  assertLocalLedgerRequest,
  assertOwnerRequest,
  LedgerHttpError,
  ledgerJson,
} from "../ledger-access";

export async function modelResponse(
  request: Request,
  send: typeof fetch = fetch
) {
  try {
    if (request.method === "GET") {
      assertOwnerRequest(request);
    } else {
      assertLocalLedgerRequest(request, true);
      if (!request.headers.has("origin")) {
        return ledgerJson({ error: modelErrorMessage(403) }, 403);
      }
    }
    return ledgerJson(await sendModelRequest(request, send));
  } catch (error) {
    // Don't relay provider diagnostics or JSON parse errors containing a key.
    const status = error instanceof LedgerHttpError ? error.status : 503;
    return ledgerJson({ error: modelErrorMessage(status) }, status);
  }
}
