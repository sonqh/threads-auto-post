import { defineConfig } from "vite";
import base from "./vite.config.ts";
import { mockApi } from "./mock/api.ts";

export default defineConfig({
  ...base,
  define: { "import.meta.env.MOCK_STUDIO": "true" },
  // Replace the entire server config so no mock request can reach the API proxy.
  server: { host: "127.0.0.1", port: 5174, strictPort: true },
  plugins: [...(base.plugins ?? []), {
    name: "mock-api",
    configureServer(server) {
      server.middlewares.use("/api", mockApi());
    },
    transformIndexHtml(html, context) {
      const path = context.originalUrl?.split("?")[0];
      if (path === "/studio" || path === "/studio-v2") {
        return html.replace("/src/main.tsx", `/src${path}/main.tsx`)
          .replace("thread-auto-post", path === "/studio" ? "Threads Studio · Mock" : "Threads Studio v2 · Mock");
      }
      return html.replace("<title>", "<title>[Mock] ");
    },
  }],
});
