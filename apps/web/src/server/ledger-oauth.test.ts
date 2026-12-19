import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { GET as status } from "../app/api/ledger/status/route";
import {
  finishLedgerOAuth,
  getLedgerAccessToken,
  hasLedgerAuthorization,
  startLedgerOAuth,
} from "./ledger-oauth";

const local = "http://127.0.0.1:3000";
const official = "https://tzzb.10jqka.com.cn";

test("private ledger status refuses cross-origin reads before accessing storage", async () => {
  const response = await status(
    new Request(`${local}/api/ledger/status`, {
      headers: { origin: "https://outside.invalid" },
    })
  );
  assert.equal(response.status, 403);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
});

test("loopback OAuth binds and consumes the browser state, persists privately and refreshes once", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "milo-oauth-test-"));
  const original = process.env.MILO_LEDGER_AUTH_DIR;
  process.env.MILO_LEDGER_AUTH_DIR = directory;
  context.after(async () => {
    if (original === undefined) {
      delete process.env.MILO_LEDGER_AUTH_DIR;
    } else {
      process.env.MILO_LEDGER_AUTH_DIR = original;
    }
    await rm(directory, { recursive: true, force: true });
  });
  let expectedChallenge = "";
  let exchanges = 0;
  let refreshes = 0;
  const registerURI = `${local}/api/ledger/callback`;
  context.mock.method(
    globalThis,
    "fetch",
    (input: string, init: RequestInit) => {
      assert.equal(init.redirect, "error");
      if (input === `${official}/.well-known/oauth-authorization-server`) {
        return Response.json({
          registration_endpoint: `${official}/oauth2/register`,
          authorization_endpoint: `${official}/oauth2/authorize`,
          token_endpoint: `${official}/oauth2/token`,
        });
      }
      if (input === `${official}/oauth2/register`) {
        const registration = JSON.parse(String(init.body));
        assert.equal(registration.token_endpoint_auth_method, "none");
        assert.deepEqual(registration.redirect_uris, [registerURI]);
        assert.equal(registration.scope, undefined);
        return Response.json({ client_id: "test-public-client" });
      }
      assert.equal(input, `${official}/oauth2/token`);
      const body = new URLSearchParams(String(init.body));
      assert.equal(body.get("resource"), `${official}/mcp`);
      if (body.get("grant_type") === "authorization_code") {
        exchanges += 1;
        assert.equal(body.get("redirect_uri"), registerURI);
        assert.equal(
          createHash("sha256")
            .update(body.get("code_verifier") ?? "")
            .digest("base64url"),
          expectedChallenge
        );
        return Response.json({
          access_token: "test-initial-access",
          refresh_token: "test-refresh",
          expires_in: 3600,
        });
      }
      refreshes += 1;
      assert.equal(body.get("grant_type"), "refresh_token");
      assert.equal(body.get("refresh_token"), "test-refresh");
      return Response.json({
        access_token: "test-renewed-access",
        expires_in: 3600,
      });
    }
  );

  assert.equal(await hasLedgerAuthorization(), false);
  assert.deepEqual(await readdir(directory), []);
  assert.equal(await getLedgerAccessToken(), null);
  assert.equal(await hasLedgerAuthorization(), false);
  // The browser-visible host can differ from Next's internal listen address.
  const connect = new Request("http://localhost:3000/api/ledger/connect", {
    headers: { host: "127.0.0.1:3000" },
  });
  const start = await startLedgerOAuth(connect);
  const authorization = new URL(start.headers.get("location") ?? "");
  assert.equal(authorization.origin, official);
  assert.equal(authorization.searchParams.get("scope"), "tools.read");
  assert.equal(authorization.searchParams.get("code_challenge_method"), "S256");
  expectedChallenge = authorization.searchParams.get("code_challenge") ?? "";
  const cookieHeader = start.headers.get("set-cookie") ?? "";
  assert.ok(cookieHeader.includes("HttpOnly; SameSite=Lax"));
  const cookie = cookieHeader.split(";")[0] ?? "";
  const callback =
    registerURI +
    "?code=test-code&state=" +
    authorization.searchParams.get("state");
  const wrongBrowser = await finishLedgerOAuth(new Request(callback));
  assert.equal(
    new URL(wrongBrowser.headers.get("location") ?? "").search,
    "?ledger=error"
  );
  assert.equal(exchanges, 0);
  const issued = await finishLedgerOAuth(
    new Request(callback, { headers: { cookie } })
  );
  assert.equal(issued.headers.get("location"), `${local}/?ledger=connected`);
  assert.equal(await hasLedgerAuthorization(), true);
  assert.equal(await getLedgerAccessToken(), "test-initial-access");
  assert.equal(exchanges, 1);
  const replay = await finishLedgerOAuth(
    new Request(callback, { headers: { cookie } })
  );
  assert.equal(replay.headers.get("location"), `${local}/?ledger=error`);
  assert.equal(exchanges, 1);

  const dbFile = join(directory, "credentials.sqlite");
  assert.equal((await stat(dbFile)).mode.toString(8).slice(-3), "600");
  const store = new DatabaseSync(dbFile);
  try {
    store.prepare("UPDATE authorization SET expires=?").run(Date.now() - 1000);
    assert.equal(await hasLedgerAuthorization(), true);
    assert.equal(refreshes, 0);
    store.exec("UPDATE authorization SET refresh=NULL");
    assert.equal(await hasLedgerAuthorization(), false);
    store.prepare("UPDATE authorization SET refresh=?").run("test-refresh");
  } finally {
    store.close();
  }
  const renewed = await Promise.all([
    getLedgerAccessToken(),
    getLedgerAccessToken(),
  ]);
  assert.deepEqual(renewed, ["test-renewed-access", "test-renewed-access"]);
  assert.equal(refreshes, 1);
});
