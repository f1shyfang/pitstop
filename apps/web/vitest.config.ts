import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "server-only": fileURLToPath(
        new URL("./src/test/server-only.ts", import.meta.url),
      ),
    },
  },
  test: {
    environment: "node",
    maxWorkers: process.env.CI ? 1 : 4,
    testTimeout: 15_000,
    hookTimeout: 30_000,
    include: [
      "src/**/*.test.ts",
      "src/**/*.test.tsx",
      "test-harness/**/*.test.ts",
      "scripts/creative-decoder/*.test.mjs",
    ],
    passWithNoTests: true,
  },
});
