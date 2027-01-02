import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Test values. The studio runs pass them on to the processes that they start.
    env: { CREDENTIALS_KEY: "0123456789abcdef".repeat(4), OPERATOR_PASSWORD: "correct horse battery" },
    include: ["tests/{studio,performance}/**/*.studio.ts"],
    setupFiles: ["tests/studio/setup.ts"],
    testTimeout: 15000,
    hookTimeout: 30000,
  },
});
