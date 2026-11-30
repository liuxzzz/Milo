import assert from "node:assert/strict";
import test from "node:test";
import { assertLocalLedgerRequest, assertOwnerRequest } from "./ledger-access";

test("one owner's private mobile origin and direct desktop access", (t) => {
  const host = "milo.example.ts.net";
  const origin = `https://${host}`;
  const owner = "investor@example.org";
  const request = (headers: Record<string, string>) =>
    new Request("http://127.0.0.1:3000/api/mandates", { headers });
  const mobile = {
    host,
    "tailscale-user-login": owner,
    "x-forwarded-proto": "https",
    "x-forwarded-host": host,
    "x-forwarded-for": "100.64.2.3",
    origin,
  };
  const savedOrigin = process.env.MILO_MOBILE_ORIGIN;
  const savedOwner = process.env.MILO_MOBILE_OWNER;
  t.after(() => {
    for (const [key, value] of [
      ["MILO_MOBILE_ORIGIN", savedOrigin],
      ["MILO_MOBILE_OWNER", savedOwner],
    ] as const) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });
  delete process.env.MILO_MOBILE_ORIGIN;
  delete process.env.MILO_MOBILE_OWNER;
  assert.throws(() => assertOwnerRequest(request(mobile)));
  process.env.MILO_MOBILE_ORIGIN = origin;
  process.env.MILO_MOBILE_OWNER = owner;
  assert.doesNotThrow(() => assertOwnerRequest(request(mobile), true));
  assert.doesNotThrow(() =>
    assertOwnerRequest(request({ host: "localhost:3000" }))
  );
  assert.throws(() => assertLocalLedgerRequest(request(mobile)));
  for (const override of [
    { "tailscale-user-login": "other@example.org" },
    { "tailscale-user-login": "" },
    { "tailscale-funnel-request": "?1" },
    { "x-forwarded-proto": "http" },
    { host: "localhost:3000" },
    { "x-forwarded-host": "localhost:3000" },
    { origin: "https://evil.invalid" },
    { "sec-fetch-site": "cross-site" },
  ]) {
    assert.throws(() =>
      assertOwnerRequest(request({ ...mobile, ...override }), true)
    );
  }
  assert.throws(() =>
    assertOwnerRequest(
      request({ host: "localhost:3000", "x-forwarded-for": "100.64.2.3" })
    )
  );

  const authority = `${host}:8443`;
  const customPort = {
    ...mobile,
    host: authority,
    "x-forwarded-host": authority,
    origin: `https://${authority}`,
  };
  process.env.MILO_MOBILE_ORIGIN = customPort.origin;
  assert.doesNotThrow(() => assertOwnerRequest(request(customPort)));
  assert.doesNotThrow(() => assertOwnerRequest(request(customPort), true));
  assert.throws(() => assertOwnerRequest(request(mobile)));
  assert.throws(() =>
    assertOwnerRequest(request({ ...customPort, "x-forwarded-host": host }))
  );
  assert.throws(() =>
    assertOwnerRequest(request({ ...customPort, origin }), true)
  );
});

test("standalone Compose validates the externally published loopback authority", (t) => {
  const saved = process.env.MILO_LOOPBACK_PUBLISHED_PORT;
  t.after(() => {
    if (saved === undefined) {
      delete process.env.MILO_LOOPBACK_PUBLISHED_PORT;
    } else {
      process.env.MILO_LOOPBACK_PUBLISHED_PORT = saved;
    }
  });
  const local = "127.0.0.1:35461";
  const request = (headers: Record<string, string>) =>
    new Request("http://0.0.0.0:3000/api/mandates", { headers });
  delete process.env.MILO_LOOPBACK_PUBLISHED_PORT;
  assert.throws(() => assertOwnerRequest(request({ host: local })));
  process.env.MILO_LOOPBACK_PUBLISHED_PORT = "35461";
  assert.doesNotThrow(() =>
    assertOwnerRequest(
      request({
        host: local,
        "x-forwarded-host": local,
        origin: `http://${local}`,
      }),
      true
    )
  );
  for (const headers of [
    { host: "192.168.1.10:35461" },
    { host: "127.0.0.1:3000" },
    { host: local, "x-forwarded-host": "not-local.test" },
    { host: local, origin: "https://not-local.test" },
  ]) {
    assert.throws(() => assertOwnerRequest(request(headers), true));
  }
});
