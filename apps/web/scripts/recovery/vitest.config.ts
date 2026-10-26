import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": resolve(import.meta.dirname, "../../src") } },
  test: {
    include: [
      "scripts/recovery/recovery.test.ts",
      "scripts/recovery/snapshot-parity.test.ts",
      "scripts/recovery/unsupported-semantics.test.ts",
      "scripts/recovery/baseline-policy.test.ts",
    ],
    environment: "node",
    testTimeout: 10_000,
  },
});
