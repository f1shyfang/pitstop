import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test-harness/user-flows-e2e/guard.test.ts"],
  },
});
