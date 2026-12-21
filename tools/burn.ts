// Run beside pnpm check to exercise deadlines under CPU contention.
// node tools/burn.ts [seconds] [workers] — Ctrl+C stops the workers early.
import { availableParallelism } from 'node:os';
import { isMainThread, Worker } from 'node:worker_threads';
import { setTimeout as delay } from 'node:timers/promises';

function positive(value: string | undefined, fallback: number, limit: number): number {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(n) || n < 1 || n > limit) {
    throw new RangeError(`Expected an integer between 1 and ${String(limit)}`);
  }
  return n;
}

if (isMainThread) {
  const capacity = availableParallelism();
  const seconds = positive(process.argv[2], 300, 1800);
  const count = positive(process.argv[3], capacity, capacity);
  const workers: Worker[] = [];
  const stop = new AbortController();
  const cancel = () => stop.abort();
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  try {
    for (let i = 0; i < count; i++) {
      const worker = new Worker(new URL(import.meta.url));
      worker.on('error', (error) => {
        console.error(error);
        process.exitCode = 1;
        cancel();
      });
      workers.push(worker);
    }
    console.log(`CPU load: ${String(count)} workers for up to ${String(seconds)} seconds`);
    await delay(seconds * 1000, undefined, { signal: stop.signal }).catch((error: unknown) => {
      if (!stop.signal.aborted) throw error;
    });
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
} else {
  // Keep the worker busy without allocating memory or doing I/O.
  const value = new Int32Array(new SharedArrayBuffer(4));
  for (;;) Atomics.add(value, 0, 1);
}
