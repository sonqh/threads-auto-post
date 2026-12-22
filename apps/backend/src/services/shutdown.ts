// REQ-WAKE-003. The worker aborts this before it closes. Preparation and readiness checks stop.
// A publish request that has already started is never aborted, because its result would be unknown.
export const shutdown = new AbortController();

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const abort = () => { clearTimeout(timer); reject(signal?.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, ms);
    signal?.addEventListener("abort", abort, { once: true });
  });
}
