import assert from "node:assert/strict";
import test from "node:test";
import { createRuntimeLifecycle } from "./runtime.js";

function gate() {
  let release: (() => void) | undefined;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  assert.ok(release);
  return { waiting, release };
}

const stopped = /stopped runtime/u;

function resources() {
  const events: string[] = [];
  return {
    events,
    probe() {
      events.push("probe");
      return Promise.resolve();
    },
    startWorkers() {
      events.push("workers");
      return Promise.resolve();
    },
    shutdown() {
      events.push("shutdown");
      return Promise.resolve();
    },
    close() {
      events.push("close");
      return Promise.resolve();
    },
  };
}

test("concurrent starts share one attempt and a failed probe can be retried", async () => {
  const db = resources();
  let online = false;
  const runtime = createRuntimeLifecycle({
    ...db,
    async probe() {
      await db.probe();
      assert.ok(online);
    },
  });
  assert.equal(await runtime.checkReady(), false);
  await Promise.all([
    assert.rejects(runtime.start()),
    assert.rejects(runtime.start()),
  ]);
  assert.equal(await runtime.checkReady(), false);
  online = true;
  await Promise.all([runtime.start(), runtime.start()]);
  await runtime.start();
  assert.equal(await runtime.checkReady(), true);
  await Promise.all([runtime.stop(), runtime.stop()]);
  assert.equal(await runtime.checkReady(), false);
  await assert.rejects(runtime.start(), stopped);
  assert.deepEqual(db.events, [
    "probe",
    "probe",
    "workers",
    "probe",
    "shutdown",
    "close",
  ]);
});

test("stop during startup drains worker initialization without publishing readiness", async () => {
  const db = resources();
  const started = gate();
  const finish = gate();
  const runtime = createRuntimeLifecycle({
    ...db,
    async startWorkers() {
      await db.startWorkers();
      started.release();
      await finish.waiting;
    },
  });
  const starting = assert.rejects(runtime.start(), stopped);
  await started.waiting;
  const closing = runtime.stop();
  assert.equal(await runtime.checkReady(), false);
  assert.deepEqual(db.events, ["probe", "workers"]);
  finish.release();
  await Promise.all([starting, closing]);
  assert.equal(await runtime.checkReady(), false);
  assert.deepEqual(db.events, ["probe", "workers", "shutdown", "close"]);
});

test("stop during the first probe skips workers and closes storage even if shutdown fails", async () => {
  const db = resources();
  const runtime = createRuntimeLifecycle({
    ...db,
    async shutdown() {
      await db.shutdown();
      throw new Error("shutdown failed");
    },
  });
  const starting = assert.rejects(runtime.start(), stopped);
  const closing = runtime.stop();
  assert.equal(runtime.stop(), closing);
  await Promise.all([starting, assert.rejects(closing)]);
  assert.deepEqual(db.events, ["probe", "shutdown", "close"]);
});

test("a readiness check started before shutdown cannot advertise a stopped service", async () => {
  const runtime = createRuntimeLifecycle(resources());
  await runtime.start();
  const ready = runtime.checkReady();
  await runtime.stop();
  assert.equal(await ready, false);
});
