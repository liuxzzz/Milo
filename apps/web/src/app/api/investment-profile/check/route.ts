import { assertOwnerRequest, ledgerJson } from "@/server/ledger-access";
import {
  checkProfileRule,
  profileErrorResponse,
} from "@/server/services/investment-profile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    assertOwnerRequest(request, true);
    return ledgerJson(await checkProfileRule(request));
  } catch (error) {
    return profileErrorResponse(error);
  }
}
