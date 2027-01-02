const dayMs = 86_400_000;
const leadMs = 10 * dayMs;

// REQ-TOK-001. Threads renews only a token that has not expired. An unknown expiry is due at once.
export const renewalAt = (expiresAt?: Date | null, now = Date.now()) =>
  new Date(expiresAt ? Math.max(now, expiresAt.getTime() - leadMs) : now);

// A short lifetime must not start a loop of requests.
export const afterRenewal = (expiresAt: Date, now = Date.now()) =>
  new Date(Math.min(expiresAt.getTime(), Math.max(now + dayMs, expiresAt.getTime() - leadMs)));

// Threads can refuse a token that is less than a day old. A temporary failure deserves an earlier attempt.
export const afterFailure = (temporary: boolean, expiresAt?: Date | null, now = Date.now()) =>
  new Date(Math.min(expiresAt?.getTime() ?? Infinity, now + (temporary ? dayMs / 24 : dayMs)));
