import { deskCommand, record } from "../services/DeskCommand.js";
import { parseSchedule } from "./parseSchedule.js";
import { Router, type ErrorRequestHandler } from "express";
import { WorkCoordinator } from "../services/WorkCoordinator.js";
import { DeskError, deskCalendar, deskDetail, deskParams, deskScope, listDesk } from "../services/DeskQuery.js";

// REQ-DESK-001. Mount only in the explicitly trusted operator workspace.
export const deskRouter = Router();
const repairs = new WorkCoordinator();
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
// Preview or run the worker's reconciliation for one account. REQ-PUSH-005
deskRouter.post("/repair", async (req, res) => {
  const body: unknown = req.body;
  if (!record(body) || typeof body.accountId !== "string" || typeof body.dryRun !== "boolean") {
    throw new DeskError(400, "Choose an account and a mode");
  }
  await deskScope(operator(), body.accountId);
  res.json({ dryRun: body.dryRun, counts: await repairs.repair(body.accountId, body.dryRun) });
});
deskRouter.post("/:id/actions", async (req, res) => {
  const body: unknown = req.body;
  let schedule;
  if (record(body) && body.action === "schedule") {
    if (!record(body.schedule)) throw new DeskError(400, "Missing schedule");
    try { schedule = parseSchedule(body.schedule); }
    catch { throw new DeskError(400, "Invalid schedule"); }
  }
  const result = await deskCommand(operator(), req.params.id, body, schedule);
  res.status("accepted" in result ? 202 : 200).json(result);
});
export const handleDeskError: ErrorRequestHandler = (err: unknown, _req, res, _next) => {
  if (err instanceof DeskError) res.status(err.status).json({ error: err.message });
  else res.status(503).json({ error: "Studio unavailable" });
};
deskRouter.use(handleDeskError);
