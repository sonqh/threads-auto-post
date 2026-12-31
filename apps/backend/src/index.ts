import { connectDatabase } from "./config/database.js";
import { appConfig } from "./config/env.js";
import { log, logger } from "./config/logger.js";
import { secureStoredCredentials } from "./services/credentialStore.js";
import { ChangeSource } from "./services/ChangeSource.js";
import { watchQueue } from "./services/queueLifecycle.js";
import { WorkspaceEvents } from "./services/WorkspaceEvents.js";
import { createApp } from "./app.js";
import { requireOperatorPassword } from "./services/operatorSession.js";

const PORT = appConfig.server.port;
logger.defaultMeta = { process: "api" };
const workspaceEvents = new WorkspaceEvents();
const app = createApp(workspaceEvents);

// Start server
const startServer = async () => {
  try {
    requireOperatorPassword();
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
