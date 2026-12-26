import { env } from "@repo/env/server";
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: [
    "./src/modules/users/infrastructure/schema.ts",
    "./src/modules/chat/schema.ts",
    "./src/modules/identity/infrastructure/schema.ts",
    "./src/modules/identity/infrastructure/dataset-bindings-schema.ts",
    "../../packages/datasets-infrastructure/src/schema.ts",
    "./src/modules/brand/infrastructure/schema.ts",
    "./src/modules/brand/infrastructure/media-schema.ts",
    "./src/modules/brand/infrastructure/social-schema.ts",
    "./src/modules/intelligence/infrastructure/schema.ts",
    "./src/modules/planning/infrastructure/schema.ts",
    "./src/modules/creative/infrastructure/schema.ts",
    "./src/modules/creative/outbound/infrastructure/schema.ts",
    "./src/modules/creative/social-posts/infrastructure/schema.ts",
    "./src/modules/publishing/infrastructure/schema.ts",
    "./src/modules/advertising/infrastructure/schema.ts",
    "./src/modules/performance/infrastructure/schema.ts",
    "./src/modules/billing/infrastructure/schema.ts",
    "./src/modules/provisioning/infrastructure/schema.ts",
  ],
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url: env.DATABASE_URL_UNPOOLED ?? env.DATABASE_URL,
  },
});
