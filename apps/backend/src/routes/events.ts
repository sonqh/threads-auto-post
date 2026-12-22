import { Router } from "express";
import { DeskError, deskParams, deskScope } from "../services/DeskQuery.js";
import type { WorkspaceEvents } from "../services/WorkspaceEvents.js";
import { handleDeskError, operator } from "./desk.js";

// REQ-PUSH-002. The classic screens and Studio share this stream. It carries no content or credentials.
export function eventsRouter(events: WorkspaceEvents) {
  const router = Router();
  router.get("/", async (req, res) => {
    if (req.get("sec-fetch-site") === "cross-site") throw new DeskError(403, "Cross-site streams are not allowed");
    const { accountId } = deskParams(req.query, ["accountId"]);
    const { credentials } = await deskScope(operator(), accountId);
    if (res.destroyed) return;
    const accounts = accountId ? [accountId] : credentials.map((credential) => String(credential._id));
    if (!events.connect(res, { accountId, accounts })) throw new DeskError(503, "Too many open workspaces");
  });
  router.use(handleDeskError);
  return router;
}
