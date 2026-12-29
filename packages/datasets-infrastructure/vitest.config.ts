import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Each PGlite suite boots its own database during setup.
    maxWorkers: process.env.CI
      ? Math.min(2, availableParallelism())
      : undefined,
  },
});
