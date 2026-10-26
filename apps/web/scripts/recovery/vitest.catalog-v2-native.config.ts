import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": resolve(import.meta.dirname, "../../src") } },
  test: {
    include: [
      "scripts/recovery/catalog-v2-native-guard.test.ts",
      "scripts/recovery/catalog-v2.postgres.integration.test.ts",
    ],
    environment: "node",
    testTimeout: 240_000,
    hookTimeout: 240_000,
    maxWorkers: 1,
  },
});
