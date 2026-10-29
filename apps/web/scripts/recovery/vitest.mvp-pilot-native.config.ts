import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

const webRoot = resolve(import.meta.dirname, "../..");

export default defineConfig({
  root: webRoot,
  test: {
    include: [
      "src/modules/billing/infrastructure/pilot.postgres.integration.test.ts",
      "src/modules/identity/application/pilot-enrollment.postgres.integration.test.ts",
    ],
    environment: "node",
    testTimeout: 300_000,
    hookTimeout: 300_000,
    maxWorkers: 1,
    fileParallelism: false,
    isolate: true,
  },
});
