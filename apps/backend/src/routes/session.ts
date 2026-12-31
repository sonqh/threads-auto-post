import { Router, type Request, type RequestHandler } from "express";
import { log } from "../config/logger.js";
import { endSession, hasSession, sessionMs, signInWaitMs, startSession } from "../services/operatorSession.js";
import { operator } from "./desk.js";

const cookieName = "operator_session";

function sessionCookie(req: Request, value: string, maxAgeMs: number) {
  // Nothing trusts this header for access. A forged value only makes the caller's own cookie stricter.
  const secure = req.secure || req.get("x-forwarded-proto") === "https";
  return `${cookieName}=${value}; Path=/api; Max-Age=${maxAgeMs / 1000}; HttpOnly; SameSite=Strict${secure ? "; Secure" : ""}`;
}

const readToken = (req: Request) =>
  req.get("cookie")?.split(";").map((part) => part.trim().split("=")).find(([name]) => name === cookieName)?.[1];

// REQ-ACC-001. Mount this before every other router under /api.
export const sessionRouter = Router();

sessionRouter.post("/session", async (req, res) => {
  const password: unknown = req.body?.password;
  if (typeof password !== "string" || !password) return res.status(400).json({ error: "Enter the password." });
  const wait = signInWaitMs();
  if (wait) {
    return res.status(429).set("Retry-After", String(Math.ceil(wait / 1000)))
      .json({ error: "Too many wrong passwords. Wait a minute, then try again." });
  }
  const token = await startSession(password);
  if (!token) {
    log.warn("Sign-in refused");
    return res.status(401).json({ error: "Wrong password." });
  }
  res.set("Set-Cookie", sessionCookie(req, token, sessionMs)).status(204).end();
});

const requireSession: RequestHandler = async (req, res, next) => {
  // The cookie also reaches this API from pages on other ports of the same host.
  const site = req.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return res.status(403).json({ error: "Open the app itself to use this API." });
  const token = readToken(req);
  if (!token || !await hasSession(token)) return res.status(401).json({ error: "Sign in to continue." });
  Object.assign(req, { userId: operator() });
  next();
};
sessionRouter.use(requireSession);

sessionRouter.get("/session", (_req, res) => { res.json({ signedIn: true }); });
sessionRouter.delete("/session", async (req, res) => {
  await endSession(readToken(req)!);
  res.set("Set-Cookie", sessionCookie(req, "", 0)).status(204).end();
});
