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
      "scripts/recovery/canonical-protocol.test.ts",
      "scripts/recovery/canonical-driver.test.ts",
      "scripts/recovery/canonical-installer.test.ts",
      "scripts/recovery/canonical-adoption.test.ts",
      "scripts/recovery/canonical-grant.test.ts",
      "scripts/recovery/canonical-runtime.test.ts",
      "scripts/recovery/canonical-runtime-evidence.test.ts",
      "scripts/recovery/canonical-catalog-binding.test.ts",
      "scripts/recovery/canonical-ledger-reader.test.ts",
      "scripts/recovery/canonical-runtime-cli.test.ts",
    ],
    environment: "node",
    testTimeout: 10_000,
  },
});
