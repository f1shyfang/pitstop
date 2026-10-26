import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": resolve(import.meta.dirname, "../../src") } },
  test: {
    include: [
      "scripts/recovery/canonical-reference-fixture.test.ts",
      "scripts/recovery/canonical-reference-relationships.test.ts",
      "scripts/recovery/canonical-reference.postgres.integration.test.ts",
    ],
    environment: "node",
    testTimeout: 260_000,
    maxWorkers: 1,
  },
});
