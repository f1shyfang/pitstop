import { env } from "@repo/env/server";
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: [
    "./src/modules/users/infrastructure/schema.ts",
    "./src/modules/chat/schema.ts",
    "./src/modules/identity/infrastructure/schema.ts",
    "./src/modules/identity/infrastructure/dataset-bindings-schema.ts",
    "../../packages/datasets-infrastructure/src/schema.ts",
  ],
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url: env.DATABASE_URL_UNPOOLED ?? env.DATABASE_URL,
  },
});
