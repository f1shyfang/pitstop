import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "scripts/recovery/canonical-wholefile-fixture.test.ts",
      "scripts/recovery/canonical-wholefile.postgres.integration.test.ts",
    ],
    environment: "node",
    maxWorkers: 1,
    fileParallelism: false,
    isolate: true,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
