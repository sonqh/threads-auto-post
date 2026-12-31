import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  test: {
    // Test values. The studio runs pass them on to the processes that they start.
    env: { CREDENTIALS_KEY: "0123456789abcdef".repeat(4), OPERATOR_PASSWORD: "correct horse battery" },
    environment: "node",
    globals: true,
    include: ["tests/**/*.test.ts"],
    exclude: ["node_modules"],
    testTimeout: 30000,
    hookTimeout: 30000,
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
});
