import timers from "node:timers/promises";

interface PollingOptions {
  failureDelay: number;
  onFailure: () => void;
  poll: (signal: AbortSignal) => Promise<number>;
}

// Run immediately, then wait from the end of each poll. Shutdown cancels
// the wait and drains an in-flight transaction before its database closes.
export function startPollingWorker({
  poll,
  onFailure,
  failureDelay,
}: PollingOptions) {
  const controller = new AbortController();
  const { signal } = controller;
  async function loop() {
    while (!signal.aborted) {
      let pause: number;
      try {
        // biome-ignore lint/performance/noAwaitInLoops: Polls must never overlap.
        pause = await poll(signal);
      } catch {
        if (signal.aborted) {
          return;
        }
        onFailure();
        pause = failureDelay;
      }
      if (!signal.aborted) {
        await timers.setTimeout(pause, undefined, { signal });
      }
    }
  }
  const done = loop().catch((error: unknown) => {
    if (!signal.aborted) {
      throw error;
    }
  });
  return () => {
    controller.abort();
    return done;
  };
}
