import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["scripts/recovery/canonical-relationship-projection.test.ts"],
    environment: "node",
    maxWorkers: 1,
  },
});
