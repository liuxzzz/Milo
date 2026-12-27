import "server-only";
import { readFileSync } from "node:fs";
import type { LedgerImportReason } from "@milo/contracts";

const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
const localAuthority = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/u;

// Docker's loopback port mapping reaches Next from the bridge gateway.
// Tailscale Serve sends the original client IP in X-Forwarded-For instead.
function defaultBridgeGateway() {
  if (
    !process.env.MILO_LOOPBACK_PUBLISHED_PORT ||
    process.platform !== "linux"
  ) {
    return;
  }
  try {
    const routes = readFileSync("/proc/net/route", "utf8")
      .split("\n")
      .map((line) => line.trim().split(routeSeparator));
    const gateway = routes.find((route) => route[1] === "00000000")?.[2];
    if (gateway && gatewayHex.test(gateway)) {
      return Array.from(Buffer.from(gateway, "hex").reverse()).join(".");
    }
  } catch {
    // Without an identifiable gateway, preserve the ordinary loopback guard.
  }
}
const routeSeparator = /\s+/u;
const gatewayHex = /^[0-9a-f]{8}$/iu;
const bridgeGateway = defaultBridgeGateway();

export class LedgerHttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly reason: LedgerImportReason | undefined;

  constructor(
    status: number,
    code: string,
    message: string,
    reason?: LedgerImportReason
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.reason = reason;
  }
}

function forbidden() {
  return new LedgerHttpError(
    403,
    "local_only",
    "请从本机或已授权的手机打开 Milo。"
  );
}

function assertOrigin(request: Request, expected: string, required: boolean) {
  const origin = request.headers.get("origin");
  if (
    request.headers.get("sec-fetch-site") === "cross-site" ||
    (origin !== null && origin !== expected) ||
    (required && origin === null)
  ) {
    throw new LedgerHttpError(
      403,
      "invalid_origin",
      "请从 Milo 首页发起操作。"
    );
  }
}

function isLoopbackRequest(request: Request) {
  const url = new URL(request.url);
  const { headers } = request;
  const host = headers.get("host")?.toLowerCase() ?? url.host;
  const forwardedHost = headers.get("x-forwarded-host")?.toLowerCase();
  const publishedPort = process.env.MILO_LOOPBACK_PUBLISHED_PORT;
  // Next standalone derives request.url from its *listener*. In Compose
  // that listener is 0.0.0.0:3000, published only on host loopback.
  const fromCompose = Boolean(
    publishedPort &&
      url.origin === "http://0.0.0.0:3000" &&
      (host.endsWith(`:${publishedPort}`) ||
        (publishedPort === "80" && loopbackHosts.has(host)))
  );
  // Serve sets the original host and client IP. An inbound proxied request
  // must never inherit the local user's access by presenting a loopback Host.
  if (
    !(
      localAuthority.test(host) &&
      (loopbackHosts.has(url.hostname) || fromCompose)
    ) ||
    (forwardedHost && forwardedHost !== host) ||
    headers.has("tailscale-user-login") ||
    headers.has("tailscale-funnel-request")
  ) {
    return false;
  }
  const forwardedFor = headers.get("x-forwarded-for");
  if (
    process.env.MILO_MOBILE_ORIGIN &&
    forwardedFor &&
    !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(forwardedFor) &&
    !(
      fromCompose &&
      bridgeGateway &&
      (forwardedFor === bridgeGateway ||
        forwardedFor === `::ffff:${bridgeGateway}`)
    )
  ) {
    return false;
  }
  return true;
}

export function assertLocalLedgerRequest(request: Request, write = false) {
  if (!isLoopbackRequest(request)) {
    throw forbidden();
  }
  if (write) {
    const url = new URL(request.url);
    assertOrigin(
      request,
      `${url.protocol}//${request.headers.get("host") ?? url.host}`,
      false
    );
  }
}

// Mobile traffic reaches the loopback listener exclusively via Tailscale Serve.
// Serve strips caller-supplied identity headers and supplies the authenticated login.
export function assertOwnerRequest(request: Request, write = false) {
  if (isLoopbackRequest(request)) {
    // Private GETs should also refuse an explicit cross-origin browser request.
    // Keep the standalone OAuth callback on its dedicated loopback guard.
    assertLocalLedgerRequest(request, true);
    return;
  }
  const origin = process.env.MILO_MOBILE_ORIGIN;
  const mobileUrl = origin ? URL.parse(origin) : null;
  const owner = process.env.MILO_MOBILE_OWNER;
  const { headers } = request;
  const host = headers.get("host")?.toLowerCase();
  if (
    !(owner && mobileUrl?.hostname.endsWith(".ts.net")) ||
    mobileUrl.protocol !== "https:" ||
    mobileUrl.origin !== origin ||
    mobileUrl.host !== host ||
    headers.get("x-forwarded-proto") !== "https" ||
    headers.get("x-forwarded-host")?.toLowerCase() !== host ||
    headers.has("tailscale-funnel-request") ||
    headers.get("tailscale-user-login") !== owner
  ) {
    throw forbidden();
  }
  assertOrigin(request, mobileUrl.origin, write);
}

export function ledgerJson(value: unknown, status = 200) {
  return Response.json(value, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export function ledgerErrorResponse(error: unknown) {
  if (error instanceof LedgerHttpError) {
    return ledgerJson(
      {
        error: {
          code: error.code,
          message: error.message,
          reason: error.reason,
        },
      },
      error.status
    );
  }
  return ledgerJson(
    {
      error: {
        code: "ledger_storage_error",
        message: "无法访问本地账本存储，请检查数据库服务与迁移。",
      },
    },
    503
  );
}
