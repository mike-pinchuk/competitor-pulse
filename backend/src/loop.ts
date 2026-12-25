import { setTimeout as sleep } from "node:timers/promises";

/**
 * Runs `step` until the signal aborts. A step returns how long to wait (ms) before the next one.
 * An error is logged and the loop goes on, so a short database outage does not stop the worker.
 */
export async function runLoop(
  name: string,
  signal: AbortSignal,
  step: () => Promise<number>,
): Promise<void> {
  while (!signal.aborted) {
    let waitMs: number;
    try {
      waitMs = await step();
    } catch (error) {
      console.error(`[${name}]`, error);
      waitMs = 1000;
    }
    if (waitMs > 0) await sleep(waitMs, undefined, { signal }).catch(() => {});
  }
}
