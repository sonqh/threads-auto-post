import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/{studio,performance}/**/*.studio.ts"],
    setupFiles: ["tests/studio/setup.ts"],
    testTimeout: 15000,
    hookTimeout: 30000,
  },
});
