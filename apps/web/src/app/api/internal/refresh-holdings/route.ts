import { timingSafeEqual } from "node:crypto";
import { LedgerHttpError, ledgerJson } from "@/server/ledger-access";
import { importHoldings } from "@/server/services/ledger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const token = process.env.MILO_CHAT_TOKEN;
  const provided = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${token}`);
  if (
    !(
      token &&
      provided.length === expected.length &&
      timingSafeEqual(provided, expected)
    )
  ) {
    return ledgerJson({ status: "unavailable" }, 403);
  }
  try {
    await importHoldings(
      request.headers.get("x-milo-ledger-source") === "ths"
        ? "ths"
        : "unspecified"
    );
    return ledgerJson({ status: "imported" });
  } catch (error) {
    if (
      error instanceof LedgerHttpError &&
      error.code === "ledger_source_required"
    ) {
      return ledgerJson({ status: "source_required" });
    }
    if (error instanceof LedgerHttpError && error.code === "ledger_changed") {
      return ledgerJson({ status: "snapshot_changed" });
    }
    if (
      error instanceof LedgerHttpError &&
      error.code === "ledger_unauthorized"
    ) {
      return ledgerJson({ status: "authorization_required" });
    }
    return ledgerJson({ status: "unavailable" }, 503);
  }
}
