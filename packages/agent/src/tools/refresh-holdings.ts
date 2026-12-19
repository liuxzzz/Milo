import { existsSync } from "node:fs";

interface ImportResult {
  status:
    | "imported"
    | "authorization_required"
    | "source_required"
    | "snapshot_changed"
    | "unavailable";
}

// OAuth credentials are owned by Web. Only the outcome of the import goes to the model.
export async function refreshChatHoldings(
  signal?: AbortSignal,
  explicitSource = false
): Promise<ImportResult> {
  const token = process.env.MILO_CHAT_TOKEN;
  if (!token) {
    return { status: "unavailable" };
  }
  const origin = URL.parse(
    process.env.MILO_WEB_URL || `http://127.0.0.1:${process.env.PORT || "3000"}`
  );
  const compose =
    origin?.origin === "http://web:3000" && existsSync("/.dockerenv");
  if (
    !origin ||
    origin.username ||
    origin.password ||
    !["http:", "https:"].includes(origin.protocol) ||
    !(compose || ["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname))
  ) {
    return { status: "unavailable" };
  }
  const timeout = AbortSignal.timeout(45_000);
  try {
    const response = await fetch(
      new URL("/api/internal/refresh-holdings", origin),
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          ...(explicitSource ? { "x-milo-ledger-source": "ths" } : {}),
        },
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      }
    );
    if (response.ok) {
      const result: unknown = await response.json();
      if (
        result &&
        typeof result === "object" &&
        "status" in result &&
        (result.status === "imported" ||
          result.status === "source_required" ||
          result.status === "snapshot_changed" ||
          result.status === "authorization_required")
      ) {
        return { status: result.status };
      }
    } else {
      await response.body?.cancel();
    }
  } catch {
    signal?.throwIfAborted();
  }
  return { status: "unavailable" };
}
