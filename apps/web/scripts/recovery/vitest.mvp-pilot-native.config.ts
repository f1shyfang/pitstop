import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

const webRoot = resolve(import.meta.dirname, "../..");

export default defineConfig({
  root: webRoot,
  // Keep Vitest/Vite transform and result caches inside the private ignored
  // pilot run tree, where the source inventory explicitly accounts for them.
  cacheDir: resolve(webRoot, "../.work/mvp-pilot-test/vite-cache"),
  resolve: {
    alias: {
      "@": resolve(webRoot, "src"),
      "server-only": resolve(webRoot, "node_modules/server-only/empty.js"),
    },
  },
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
