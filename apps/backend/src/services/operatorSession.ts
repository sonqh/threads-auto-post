import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { OperatorSession } from "../models/OperatorSession.js";

export const sessionMs = 14 * 86_400_000;
const minimumLength = 12;
const attemptLimit = 5;
const attemptWindowMs = 60_000;

export function requireOperatorPassword(env = process.env): string {
  const password = env.OPERATOR_PASSWORD ?? "";
  if (password.length < minimumLength) {
    throw new Error(`Set OPERATOR_PASSWORD to at least ${minimumLength} characters. The API does not start without it.`);
  }
  return password;
}

// The password is the key, so a new password ends every session.
const sessionId = (token: string) => createHmac("sha256", requireOperatorPassword()).update(token).digest("hex");
const digest = (value: string) => createHash("sha256").update(value).digest();

// One limit for all clients. The API cannot trust the address that a client reports.
let failures: number[] = [];
export function signInWaitMs(now = Date.now()) {
  failures = failures.filter((at) => at > now - attemptWindowMs);
  return failures.length < attemptLimit ? 0 : failures[0] + attemptWindowMs - now;
}

export async function startSession(password: string) {
  if (!timingSafeEqual(digest(password), digest(requireOperatorPassword()))) {
    failures.push(Date.now());
    return undefined;
  }
  failures = [];
  const token = randomBytes(32).toString("base64url");
  await OperatorSession.create({ _id: sessionId(token), expiresAt: new Date(Date.now() + sessionMs) });
  return token;
}

export const hasSession = async (token: string) =>
  await OperatorSession.exists({ _id: sessionId(token), expiresAt: { $gt: new Date() } }) !== null;

export const endSession = async (token: string) => { await OperatorSession.deleteOne({ _id: sessionId(token) }); };
