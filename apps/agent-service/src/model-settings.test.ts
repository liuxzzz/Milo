import assert from "node:assert/strict";
import { once } from "node:events";
import { chmod, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { modelBodyLimit } from "@milo/contracts";
import { createHealthServer } from "./http.js";
import { createModelSettings } from "./model-settings.js";

const token = "local-test-token";
const apiKey = "sk-synthetic-deepseek-key";
const ids = ["deepseek-flash", "deepseek-pro"];
const first = { apiKey, model: "deepseek-flash" };
const settings = { configured: true, model: first.model, models: ids };
const empty = { configured: false, model: null, models: [] };
const { signal } = new AbortController();
const success = () =>
  Promise.resolve(Response.json({ data: ids.map((id) => ({ id })) }));

async function fixture(
  t: TestContext,
  send: typeof fetch = success,
  fallback?: typeof first
) {
  const root = await mkdtemp(join(tmpdir(), "milo-model-test-"));
  const directory = join(root, "model");
  t.after(() => rm(root, { recursive: true, force: true }));
  const closed: string[] = [];
  const options = {
    directory,
    send,
    fallback,
    createChat: ({ model }: typeof first) => ({
      model,
      close() {
        closed.push(model);
        return Promise.resolve();
      },
    }),
    onCloseError: () => assert.fail("session should close"),
  };
  const models = await createModelSettings(options);
  const server = createHealthServer({
    checkReady: () => Promise.resolve(true),
    chatToken: token,
    models,
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
    return models.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/model`;
  const call = (
    method = "GET",
    input?: unknown,
    headers?: Record<string, string>
  ) =>
    fetch(url, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        ...headers,
      },
      ...(input !== undefined && { body: JSON.stringify(input) }),
    });
  return { call, options, models, closed, directory };
}

test("model API requires the service token and never forwards invalid input to DeepSeek", async (t) => {
  let called = false;
  const { call } = await fixture(t, () => {
    called = true;
    return success();
  });
  assert.equal(
    (await call("GET", undefined, { authorization: "" })).status,
    401
  );
  assert.equal(
    (await call("PUT", first, { authorization: "Bearer wrong" })).status,
    401
  );
  assert.equal((await call("PATCH")).status, 405);
  assert.equal(
    (await call("POST", {}, { "content-type": "text/plain" })).status,
    415
  );
  assert.equal(
    (await call("POST", { apiKey: "a".repeat(modelBodyLimit) })).status,
    413
  );
  assert.equal(
    (await call("POST", { apiKey, baseURL: "https://elsewhere.invalid" }))
      .status,
    400
  );
  assert.equal((await call("POST", {})).status, 400);
  assert.equal((await call("PUT", { model: first.model })).status, 400);
  assert.equal((await call("PUT", { apiKey })).status, 400);
  assert.equal(called, false);
});

test("verification never persists credentials, save rechecks the choice and restart reads a private file", async (t) => {
  let requests = 0;
  const { call, options, directory } = await fixture(t, (url, init) => {
    requests += 1;
    assert.equal(String(url), "https://api.deepseek.com/models");
    assert.equal(
      new Headers(init?.headers).get("authorization"),
      `Bearer ${apiKey}`
    );
    assert.equal(init?.redirect, "error");
    assert.equal(init?.cache, "no-store");
    assert.equal(init?.body, undefined);
    assert.ok(init?.signal);
    return success();
  });
  assert.deepEqual(await (await call()).json(), empty);
  assert.equal(requests, 0);
  assert.deepEqual(await (await call("POST", { apiKey })).json(), {
    models: ids,
  });
  assert.equal((await call("PUT", { apiKey, model: "obsolete" })).status, 412);
  assert.deepEqual(await (await call()).json(), empty);
  await assert.rejects(stat(directory), { code: "ENOENT" });
  const saved = await call("PUT", first);
  assert.equal(saved.headers.get("cache-control"), "no-store");
  assert.deepEqual(await saved.json(), settings);
  assert.deepEqual(await (await call("POST", {})).json(), { models: ids });
  assert.deepEqual(await (await call()).json(), settings);
  assert.equal(requests, 4);
  assert.deepEqual(await readdir(directory), ["deepseek.json"]);
  assert.equal((await stat(directory)).mode % 0o1000, 0o700);
  const path = join(directory, "deepseek.json");
  assert.equal((await stat(path)).mode % 0o1000, 0o600);
  const restarted = await createModelSettings({
    ...options,
    fallback: { apiKey: "unused", model: "old" },
  });
  assert.deepEqual(restarted.status(), settings);
  assert.equal(requests, 4);
  await restarted.list(undefined, signal);
  assert.equal(requests, 5);
  await restarted.close();
  await chmod(path, 0o644);
  await assert.rejects(createModelSettings(options), {
    message: "Invalid agent service configuration: MILO_MODEL_DIR",
  });
});

test("switching models from the environment keeps in-flight requests on their original instance", async (t) => {
  const { models, closed } = await fixture(t, success, first);
  assert.deepEqual(models.status(), { ...settings, models: [first.model] });
  let finish: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const running = models.use(async (chat) => {
    await gate;
    return chat?.model;
  });
  const saving = models.save(undefined, "deepseek-pro", signal);
  await assert.rejects(models.save(undefined, first.model, signal), {
    status: 409,
  });
  await saving;
  assert.equal(
    await models.use((chat) => Promise.resolve(chat?.model)),
    "deepseek-pro"
  );
  assert.deepEqual(closed, []);
  finish();
  assert.equal(await running, first.model);
  await models.close();
  assert.deepEqual(closed, [first.model, "deepseek-pro"]);
});

test("provider failures, echoed credentials and invalid model lists cannot replace a working setting", async (t) => {
  const { call } = await fixture(
    t,
    (_url, init) => {
      const header = new Headers(init?.headers).get("authorization");
      if (header === "Bearer invalid") {
        return Promise.resolve(new Response(apiKey, { status: 401 }));
      }
      if (header === "Bearer failure") {
        return Promise.reject(new Error(apiKey));
      }
      return Promise.resolve(Response.json({ data: [{ id: apiKey }] }));
    },
    first
  );
  const invalid = await call("PUT", { ...first, apiKey: "invalid" });
  assert.equal(invalid.status, 422);
  assert.ok(!(await invalid.text()).includes(apiKey));
  const failed = await call("PUT", { ...first, apiKey: "failure" });
  assert.equal(failed.status, 502);
  assert.ok(!(await failed.text()).includes(apiKey));
  const echoed = await call("POST", {});
  assert.equal(echoed.status, 502);
  assert.ok(!(await echoed.text()).includes(apiKey));
  assert.deepEqual(await (await call()).json(), {
    ...settings,
    models: [first.model],
  });
});

test("unsafe storage cannot replace the current model or leave a temporary key behind", async (t) => {
  const { models, directory, closed } = await fixture(t, success, first);
  await models.save(undefined, first.model, signal);
  await chmod(directory, 0o755);
  await assert.rejects(models.save(undefined, "deepseek-pro", signal), {
    status: 500,
  });
  assert.equal(models.status().model, first.model);
  assert.deepEqual(await readdir(directory), ["deepseek.json"]);
  assert.ok(closed.includes("deepseek-pro"));
});
