import cors from "cors";
import express from "express";

import mongoose from "mongoose";
import { connectDatabase } from "./config/database.js";
import { appConfig } from "./config/env.js";
import { log, logger } from "./config/logger.js";
import credentialsRouter from "./routes/credentials.js";
import { accountsRouter } from "./routes/accounts.js";
import excelRouter from "./routes/excel.js";
import { deskRouter } from "./routes/desk.js";
import { eventsRouter } from "./routes/events.js";
import postsRouter from "./routes/posts.js";
import { contentRouter } from "./routes/content.js";
import { configuredSuggestionProvider, ContentSuggestionService } from "./services/ContentSuggestionService.js";
import { secureStoredCredentials } from "./services/credentialStore.js";
import { ChangeSource } from "./services/ChangeSource.js";
import { report } from "./services/readiness.js";
import { watchQueue } from "./services/queueLifecycle.js";
import { WorkspaceEvents } from "./services/WorkspaceEvents.js";

const app = express();
const PORT = appConfig.server.port;
logger.defaultMeta = { process: "api" };
const workspaceEvents = new WorkspaceEvents();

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

// Routes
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

// Start server
const startServer = async () => {
  try {
    await connectDatabase();
    await secureStoredCredentials();
    new ChangeSource(workspaceEvents).start();
    watchQueue((available) => workspaceEvents.queueChanged(available));
    app.listen(PORT, (error?: Error) => {
      if (error) {
        log.error("API failed to listen", {
          port: PORT, code: "code" in error ? error.code : undefined, error: error.message,
        });
        process.exit(1);
      }
      log.info("API listening", { port: PORT });
    });
  } catch (error) {
    log.error("Failed to start server", { error: error instanceof Error ? error.message : "Unknown error" });
    process.exit(1);
  }
};

startServer();
