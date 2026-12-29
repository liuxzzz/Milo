import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { modelBodyLimit } from "@milo/contracts";
import { modelResponse } from "./services/model";

const apiKey = "sk-synthetic-secret";
const model = "deepseek-flash";
const settings = { configured: true, model, models: [model] };
const local = "http://localhost:3000";
const mobile = {
  host: "milo.test.ts.net",
  origin: "https://milo.test.ts.net",
  "tailscale-user-login": "me@example.org",
  "x-forwarded-proto": "https",
  "x-forwarded-host": "milo.test.ts.net",
  "x-forwarded-for": "100.64.1.1",
};

function configure(t: TestContext) {
  const env = {
    MILO_CHAT_TOKEN: "  internal-test-token  ",
    MILO_AGENT_URL: "http://127.0.0.1:4111",
    MILO_MOBILE_ORIGIN: mobile.origin,
    MILO_MOBILE_OWNER: mobile["tailscale-user-login"],
  };
  for (const [key, replacement] of Object.entries(env)) {
    const initial = process.env[key];
    process.env[key] = replacement;
    t.after(() => {
      if (initial === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = initial;
      }
    });
  }
}

function request(
  method: string,
  body?: unknown,
  headers: Record<string, string> = { origin: local }
) {
  return new Request(`${local}/api/model`, {
    method,
    headers: { ...headers, "content-type": "application/json" },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
}

test("only the desktop can verify and save a model, and the authenticated mobile owner may view status", async (t) => {
  configure(t);
  let count = 0;
  const send: typeof fetch = () => {
    count += 1;
    return Promise.resolve(Response.json(settings));
  };
  const read = await modelResponse(request("GET", undefined, mobile), send);
  assert.equal(read.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await read.json(), settings);
  const forbidden = [
    request("GET", undefined, {
      ...mobile,
      "tailscale-user-login": "unknown@example.org",
    }),
    request("POST", { apiKey }, mobile),
    request("PUT", { apiKey, model }, mobile),
    request("GET", undefined, { origin: "https://elsewhere.invalid" }),
    request("POST", {}, { origin: "https://elsewhere.invalid" }),
    request(
      "POST",
      { apiKey },
      { origin: local, "sec-fetch-site": "cross-site" }
    ),
    request("PUT", { apiKey, model }, {}),
  ];
  const responses = await Promise.all(
    forbidden.map((input) => modelResponse(input, send))
  );
  assert.ok(responses.every((response) => response.status === 403));
  assert.equal(count, 1);
});

test("the proxy only sends whitelisted JSON to the local authenticated model endpoint", async (t) => {
  configure(t);
  const inputs: unknown[] = [];
  const send: typeof fetch = (url, init) => {
    const headers = new Headers(init?.headers);
    assert.equal(String(url), "http://127.0.0.1:4111/model");
    assert.equal(init?.redirect, "error");
    assert.equal(init?.cache, "no-store");
    assert.equal(headers.get("cookie"), null);
    assert.equal(headers.get("authorization"), "Bearer internal-test-token");
    inputs.push(JSON.parse(String(init?.body)));
    return Promise.resolve(
      Response.json(init?.method === "POST" ? { models: [model] } : settings)
    );
  };
  const verify = await modelResponse(
    request(
      "POST",
      { apiKey },
      {
        cookie: "secret",
        authorization: "Bearer untrusted",
        origin: local,
      }
    ),
    send
  );
  assert.deepEqual(await verify.json(), { models: [model] });
  assert.equal((await modelResponse(request("POST", {}), send)).status, 200);
  assert.deepEqual(
    await (await modelResponse(request("PUT", { model }), send)).json(),
    settings
  );
  assert.equal(
    (
      await modelResponse(
        request("PUT", { apiKey, model, url: "external" }),
        send
      )
    ).status,
    400
  );
  assert.equal(
    (
      await modelResponse(
        request("POST", { apiKey: "a".repeat(modelBodyLimit) }),
        send
      )
    ).status,
    413
  );
  process.env.MILO_AGENT_URL = "https://remote.invalid";
  assert.equal(
    (await modelResponse(request("POST", { apiKey }), send)).status,
    503
  );
  assert.deepEqual(inputs, [{ apiKey }, {}, { model }]);
});

test("unexpected payloads and upstream failures never reflect credentials in a browser response", async (t) => {
  configure(t);
  const upstream = [
    Response.json({ ...settings, apiKey }),
    Response.json({ ...settings, models: [model, apiKey] }),
    new Response(apiKey, { status: 422 }),
    new Response(apiKey, { status: 401 }),
  ];
  const results = await Promise.all(
    upstream.map((response) =>
      modelResponse(request("PUT", { apiKey, model }), () =>
        Promise.resolve(response)
      )
    )
  );
  assert.deepEqual(
    results.map((res) => res.status),
    [502, 502, 422, 503]
  );
  const bodies = await Promise.all(results.map((res) => res.text()));
  assert.ok(
    bodies.every((body) => body.includes('"error":') && !body.includes(apiKey))
  );
});
