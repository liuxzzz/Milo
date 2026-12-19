import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, open, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

const issuer = "https://tzzb.10jqka.com.cn";
const resource = `${issuer}/mcp`;
const scope = "tools.read";
const pendingLifetimeSeconds = 600;
const cookieName = "milo_ledger_login";
const callbackPath = "/api/ledger/callback";
const browserCookie =
  /(?:^|;\s*)milo_ledger_login=(?<binding>[\w-]{43})(?:;|$)/u;
const trailingSlash = /\/$/u;
const nonce = () => randomBytes(32).toString("base64url");
const digest = (value: string) =>
  createHash("sha256").update(value).digest("base64url");

function credentialDirectory() {
  return (
    process.env.MILO_LEDGER_AUTH_DIR || join(homedir(), ".milo", "ledger-auth")
  );
}

// Status reads must not create credentials, acquire a refresh lease or contact
// the provider. Only an explicit import can establish remote token validity.
export async function hasLedgerAuthorization() {
  const filename = join(credentialDirectory(), "credentials.sqlite");
  try {
    await stat(filename);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
  const store = new DatabaseSync(filename, { readOnly: true });
  try {
    store.exec("PRAGMA busy_timeout = 3000");
    return Boolean(
      store
        .prepare(`
        SELECT 1 FROM authorization WHERE id=1 AND length(trim(access))>0
        AND (expires IS NULL OR expires>? OR length(trim(refresh))>0)
      `)
        .get(Date.now())
    );
  } finally {
    store.close();
  }
}

// The local user owns one authorization. SQLite atomically claims callbacks
// and refreshes across Next.js requests and workers; business data lives in PG.
async function withStore<T>(action: (store: DatabaseSync) => T): Promise<T> {
  const directory = credentialDirectory();
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const filename = join(directory, "credentials.sqlite");
  const file = await open(filename, "a", 0o600);
  await file.close();
  const store = new DatabaseSync(filename);
  try {
    store.exec(`
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS clients (redirect TEXT PRIMARY KEY, client TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS pending (
        state TEXT PRIMARY KEY, binding TEXT NOT NULL, redirect TEXT NOT NULL,
        client TEXT NOT NULL, verifier TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS authorization (
        id INTEGER PRIMARY KEY CHECK (id = 1), client TEXT NOT NULL, access TEXT NOT NULL,
        refresh TEXT, expires INTEGER, lease TEXT, lease_until INTEGER NOT NULL DEFAULT 0);
    `);
    return action(store);
  } finally {
    store.close();
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("投资账本授权服务返回格式异常");
  }
  return value as Record<string, unknown>;
}

function requiredString(value: unknown): string {
  if (typeof value !== "string" || !value) {
    throw new Error("投资账本授权信息不完整");
  }
  return value;
}

class InvalidGrant extends Error {}

async function providerRequest(
  path: string,
  payload?: URLSearchParams | Record<string, unknown>
) {
  const form = payload instanceof URLSearchParams;
  const response = await fetch(`${issuer}${path}`, {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
    ...(payload && {
      method: "POST",
      headers: {
        "content-type": form
          ? "application/x-www-form-urlencoded"
          : "application/json",
        accept: "application/json",
      },
      body: form ? payload.toString() : JSON.stringify(payload),
    }),
  });
  const value = asRecord(await response.json());
  if (!response.ok) {
    if (response.status === 400 && value.error === "invalid_grant") {
      throw new InvalidGrant("投资账本授权已失效");
    }
    throw new Error("投资账本授权服务暂时不可用");
  }
  return value;
}

async function clientFor(redirect: string) {
  const cached = await withStore((db) =>
    db.prepare("SELECT client FROM clients WHERE redirect=?").get(redirect)
  );
  if (cached) {
    return requiredString(cached.client);
  }
  const meta = await providerRequest("/.well-known/oauth-authorization-server");
  if (
    meta.registration_endpoint !== `${issuer}/oauth2/register` ||
    meta.authorization_endpoint !== `${issuer}/oauth2/authorize` ||
    meta.token_endpoint !== `${issuer}/oauth2/token`
  ) {
    throw new Error("投资账本授权地址发生变更");
  }
  const result = await providerRequest("/oauth2/register", {
    client_name: "Milo",
    redirect_uris: [redirect],
    response_types: ["code"],
    grant_types: ["authorization_code", "refresh_token"],
    token_endpoint_auth_method: "none",
  });
  const client = requiredString(result.client_id);
  return withStore((db) => {
    db.prepare("INSERT OR IGNORE INTO clients VALUES (?,?)").run(
      redirect,
      client
    );
    return requiredString(
      db.prepare("SELECT client FROM clients WHERE redirect=?").get(redirect)
        ?.client
    );
  });
}

// The route first enforces the local Host boundary. Next.js can internally
// resolve request.url to a different host than the browser, especially in Docker.
function callbackFor(request: Request): URL {
  const url = new URL(request.url);
  const host = request.headers.get("host") ?? url.host;
  return new URL(callbackPath, `${url.protocol}//${host}`);
}

function redirectWithCookie(
  url: URL,
  cookie: string,
  lifetime: number,
  secure: boolean
) {
  const attributes = `Path=${callbackPath}; HttpOnly; SameSite=Lax; Max-Age=${lifetime}${secure ? "; Secure" : ""}`;
  return new Response(null, {
    status: 303,
    headers: {
      location: url.href,
      "set-cookie": `${cookieName}=${cookie}; ${attributes}`,
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
    },
  });
}

export async function startLedgerOAuth(request: Request): Promise<Response> {
  const redirect = callbackFor(request);
  const client = await clientFor(redirect.href);
  const state = nonce();
  const binding = nonce();
  const verifier = nonce();
  await withStore((db) => {
    db.prepare("DELETE FROM pending WHERE expires<=?").run(Date.now());
    db.prepare("INSERT INTO pending VALUES (?,?,?,?,?,?)").run(
      state,
      digest(binding),
      redirect.href,
      client,
      verifier,
      Date.now() + pendingLifetimeSeconds * 1000
    );
  });
  const url = new URL("/oauth2/authorize", issuer);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: client,
    redirect_uri: redirect.href,
    scope,
    resource,
    state,
    code_challenge: digest(verifier),
    code_challenge_method: "S256",
  }).toString();
  return redirectWithCookie(
    url,
    binding,
    pendingLifetimeSeconds,
    redirect.protocol === "https:"
  );
}

async function grant(fields: Record<string, string>) {
  const result = await providerRequest(
    "/oauth2/token",
    new URLSearchParams({ ...fields, resource })
  );
  const expiresIn = result.expires_in;
  if (
    expiresIn !== undefined &&
    (typeof expiresIn !== "number" ||
      !Number.isFinite(expiresIn) ||
      expiresIn <= 0)
  ) {
    throw new Error("投资账本授权有效期异常");
  }
  if (
    typeof result.scope === "string" &&
    !result.scope.split(" ").includes(scope)
  ) {
    throw new Error("投资账本未授予读取权限");
  }
  return {
    access: requiredString(result.access_token),
    refresh:
      typeof result.refresh_token === "string" ? result.refresh_token : null,
    expires:
      typeof expiresIn === "number" ? Date.now() + expiresIn * 1000 : null,
  };
}

export async function finishLedgerOAuth(request: Request): Promise<Response> {
  const redirect = callbackFor(request);
  const result = new URL("/?ledger=error", redirect);
  const params = new URL(request.url).searchParams;
  const state = params.get("state");
  const binding = browserCookie.exec(request.headers.get("cookie") ?? "")
    ?.groups?.binding;
  if (!(state && binding)) {
    return ledgerOAuthErrorRedirect(request);
  }
  const pending = await withStore((db) =>
    db
      .prepare(`
    DELETE FROM pending WHERE state=? AND binding=? AND redirect=? AND expires>?
    RETURNING client, verifier`)
      .get(state, digest(binding), redirect.href, Date.now())
  );
  if (!pending) {
    return ledgerOAuthErrorRedirect(request);
  }
  const code = params.get("code");
  const actualIssuer = params.get("iss")?.replace(trailingSlash, "");
  if (
    code &&
    !params.has("error") &&
    (!actualIssuer || actualIssuer === issuer)
  ) {
    const client = requiredString(pending.client);
    const token = await grant({
      grant_type: "authorization_code",
      client_id: client,
      code,
      redirect_uri: redirect.href,
      code_verifier: requiredString(pending.verifier),
    });
    await withStore((db) =>
      db
        .prepare(`
      INSERT OR REPLACE INTO authorization(id,client,access,refresh,expires)
      VALUES (1,?,?,?,?)`)
        .run(client, token.access, token.refresh, token.expires)
    );
    result.search = "ledger=connected";
  }
  return redirectWithCookie(result, "", 0, redirect.protocol === "https:");
}

async function refreshAuthorization(
  lease: string,
  client: string,
  refresh: string
) {
  try {
    const token = await grant({
      grant_type: "refresh_token",
      refresh_token: refresh,
      client_id: client,
    });
    const changed = await withStore(
      (db) =>
        db
          .prepare(`
      UPDATE authorization SET access=?,refresh=?,expires=?,lease=NULL,lease_until=0 WHERE lease=?`)
          .run(token.access, token.refresh ?? refresh, token.expires, lease)
          .changes
    );
    return changed ? token.access : undefined;
  } catch (error) {
    if (error instanceof InvalidGrant) {
      const changed = await withStore(
        (db) =>
          db.prepare("DELETE FROM authorization WHERE lease=?").run(lease)
            .changes
      );
      return changed ? null : undefined;
    }
    throw error;
  } finally {
    await withStore((db) =>
      db
        .prepare(
          "UPDATE authorization SET lease=NULL,lease_until=0 WHERE lease=?"
        )
        .run(lease)
    );
  }
}

async function readOrRefresh(deadline: number): Promise<string | null> {
  if (Date.now() >= deadline) {
    throw new Error("投资账本授权正在续期，请稍后重试");
  }
  const lease = nonce();
  const record = await withStore((db) =>
    db.prepare("SELECT * FROM authorization WHERE id=1").get()
  );
  if (!record) {
    return null;
  }
  const until = record.expires;
  if (
    until === null ||
    (typeof until === "number" && until > Date.now() + 15_000)
  ) {
    return requiredString(record.access);
  }
  if (!record.refresh) {
    return typeof until === "number" && until > Date.now()
      ? requiredString(record.access)
      : null;
  }
  const claimed = await withStore(
    (db) =>
      db
        .prepare(`
      UPDATE authorization SET lease=?,lease_until=?
      WHERE id=1 AND access=? AND lease_until<=?`)
        .run(
          lease,
          Date.now() + 15_000,
          requiredString(record.access),
          Date.now()
        ).changes
  );
  if (claimed) {
    const token = await refreshAuthorization(
      lease,
      requiredString(record.client),
      requiredString(record.refresh)
    );
    if (token !== undefined) {
      return token;
    }
  } else {
    await delay(150);
  }
  return readOrRefresh(deadline);
}

export function getLedgerAccessToken(): Promise<string | null> {
  return readOrRefresh(Date.now() + 25_000);
}

export function ledgerOAuthErrorRedirect(request: Request): Response {
  return new Response(null, {
    status: 303,
    headers: {
      location: new URL("/?ledger=error", callbackFor(request)).href,
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
    },
  });
}
