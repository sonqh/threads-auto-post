import { Router, type ErrorRequestHandler } from "express";
import { DeskError, deskCalendar, deskDetail, deskParams, deskScope, listDesk } from "../services/DeskQuery.js";

// REQ-DESK-001. Mount only in the explicitly trusted operator workspace.
export const deskRouter = Router();
export const operator = () => process.env.ADMIN_USER_ID || "admin";

deskRouter.get("/", async (req, res) => {
  const params = deskParams(req.query, ["accountId", "folder", "type", "q", "day", "timeZone", "cursor", "limit"]);
  res.json(await listDesk(await deskScope(operator(), params.accountId), params));
});
deskRouter.get("/calendar", async (req, res) => {
  const params = deskParams(req.query, ["accountId", "month", "timeZone"]);
  res.json(await deskCalendar(await deskScope(operator(), params.accountId), params));
});
deskRouter.get("/:id", async (req, res) => {
  const params = deskParams(req.query, ["accountId"]);
  res.json(await deskDetail(await deskScope(operator(), params.accountId), req.params.id));
});
const handleError: ErrorRequestHandler = (err: unknown, _req, res, _next) => {
  if (err instanceof DeskError) res.status(err.status).json({ error: err.message });
  else res.status(503).json({ error: "Studio unavailable" });
};
deskRouter.use(handleError);
