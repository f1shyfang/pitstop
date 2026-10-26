import { defineConfig } from "drizzle-kit";

// Source-only CLI config. It has no credentials and can never select the
// production env-backed config in apps/web/drizzle.config.ts.
export default defineConfig({
  schema: [
    "./src/modules/users/infrastructure/schema.ts",
    "./src/modules/identity/infrastructure/schema.ts",
    "./src/modules/billing/infrastructure/schema.ts",
    "./src/modules/brand/infrastructure/schema.ts",
    "./src/modules/brand/infrastructure/media-schema.ts",
    "./src/modules/intelligence/infrastructure/schema.ts",
    "./src/modules/planning/infrastructure/schema.ts",
    "./src/modules/creative/infrastructure/schema.ts",
    "./src/modules/publishing/infrastructure/schema.ts",
    "./src/modules/advertising/infrastructure/schema.ts",
    "./src/modules/performance/infrastructure/schema.ts",
    "./src/modules/provisioning/infrastructure/schema.ts",
  ],
  out: "./scripts/recovery/.work/source-config-output",
  dialect: "postgresql",
});
