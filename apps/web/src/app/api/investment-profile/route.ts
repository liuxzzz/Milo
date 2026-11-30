import { assertOwnerRequest, ledgerJson } from "@/server/ledger-access";
import {
  loadProfile,
  profileErrorResponse,
  updateProfile,
} from "@/server/services/investment-profile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    assertOwnerRequest(request);
    return ledgerJson(await loadProfile());
  } catch (error) {
    return profileErrorResponse(error);
  }
}

export async function PUT(request: Request) {
  try {
    assertOwnerRequest(request, true);
    return ledgerJson(await updateProfile(request));
  } catch (error) {
    return profileErrorResponse(error);
  }
}
