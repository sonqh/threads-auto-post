import { createServer } from "node:http";
import { log } from "../config/logger.js";

export interface Readiness {
  database: boolean;
  events: boolean;
  // A queue outage delays delivery. It does not stop the process from serving stored data.
  queue: boolean;
}

// REQ-WAKE-004. Liveness says that the process runs. Readiness says that it can do its work.
export function report(state: Readiness) {
  const ready = state.database && state.events;
  return { status: ready ? 200 : 503, body: {
    ready, ...state,
    ...(!ready && { action: state.database
      ? "MongoDB does not deliver changes. Run it as a replica set with a writable primary."
      : "MongoDB is not connected. Check MONGODB_URI." }),
  } };
}

// The worker has no public API, so it answers only on this machine.
export function serveReadiness(port: number, state: () => Readiness) {
  const server = createServer((request, response) => {
    const { status, body } = request.url === "/health" ? { status: 200, body: { status: "ok" } }
      : request.url === "/ready" ? report(state()) : { status: 404, body: { error: "Not found" } };
    response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end(JSON.stringify(body));
  });
  server.on("error", (error) => log.warn("Worker readiness is not available", { port, error: error.message }));
  server.listen(port, "127.0.0.1");
  return server;
}
