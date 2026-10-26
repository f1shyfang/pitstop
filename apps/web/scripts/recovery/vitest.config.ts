import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": resolve(import.meta.dirname, "../../src") } },
  test: {
    include: ["scripts/recovery/recovery.test.ts"],
    environment: "node",
    testTimeout: 10_000,
  },
});
