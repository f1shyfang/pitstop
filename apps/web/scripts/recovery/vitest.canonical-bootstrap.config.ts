import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: [
      "scripts/recovery/canonical-bootstrap-fixture.test.ts",
      "scripts/recovery/canonical-bootstrap.postgres.integration.test.ts",
    ],
    fileParallelism: false,
    maxWorkers: 1,
    testTimeout: 190_000,
    hookTimeout: 190_000,
    pool: "forks",
  },
});
