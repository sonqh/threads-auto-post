import cors from "cors";
import express from "express";
import mongoose from "mongoose";
import { appConfig } from "./config/env.js";
import credentialsRouter from "./routes/credentials.js";
import { accountsRouter } from "./routes/accounts.js";
import excelRouter from "./routes/excel.js";
import { deskRouter } from "./routes/desk.js";
import { eventsRouter } from "./routes/events.js";
import postsRouter from "./routes/posts.js";
import { contentRouter } from "./routes/content.js";
import { configuredSuggestionProvider, ContentSuggestionService } from "./services/ContentSuggestionService.js";
import { report } from "./services/readiness.js";
import { sessionRouter } from "./routes/session.js";
import type { WorkspaceEvents } from "./services/WorkspaceEvents.js";

export function createApp(workspaceEvents: WorkspaceEvents) {
  const app = express();
  // Middleware
  app.set("query parser", "extended");
  app.use(cors({ origin: appConfig.server.corsOrigin }));
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  // Keep the Express 4 default for handlers that accept an empty body.
  app.use((req, _res, next) => {
    if (req.body === undefined) req.body = {};
    next();
  });

  // REQ-ACC-001. Every route below this line needs a session. Add new routers after it.
  app.use("/api", sessionRouter);
  if (process.env.STUDIO_TRUSTED_OPERATOR === "true") app.use("/api/desk", deskRouter);
  app.use("/api/events", eventsRouter(workspaceEvents));
  app.use("/api/posts", postsRouter);
  app.use("/api/content", contentRouter(new ContentSuggestionService(configuredSuggestionProvider())));
  app.use("/api/excel", excelRouter);
  app.use("/api/credentials", credentialsRouter);
  app.use("/api/accounts", accountsRouter);

  // Health check
  app.get("/health", (req, res) => {
    res.json({ status: "ok", timestamp: new Date().toISOString() });
  });

  // REQ-WAKE-004
  app.get("/ready", (_req, res) => {
    const { status, body } = report({
      database: mongoose.connection.readyState === mongoose.ConnectionStates.connected, ...workspaceEvents.health,
    });
    res.status(status).json(body);
  });
  return app;
}
