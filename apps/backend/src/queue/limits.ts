// The Threads quota depends on these limits. Check the current quota before you raise them.
export const publishingLimits = {
  concurrency: 5,
  limiter: { max: 10, duration: 60_000 },
  stalledInterval: 30_000,
  maxStalledCount: 2,
  lockDuration: 5 * 60_000,
};
