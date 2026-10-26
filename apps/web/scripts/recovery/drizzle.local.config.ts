import { defineConfig } from "drizzle-kit";
import { assertLocalConnectionUrl } from "./local-guard";

const url = process.env.SLOWLANE_METADATA_DATABASE_URL;
if (!url) {
  throw new Error(
    "Set SLOWLANE_METADATA_DATABASE_URL from the explicitly granted local database manifest",
  );
}
assertLocalConnectionUrl(url);
const output =
  process.env.SLOWLANE_METADATA_OUTPUT_DIR ??
  "./scripts/recovery/.work/tool-output";
if (!output.replaceAll("\\", "/").startsWith("./scripts/recovery/.work/")) {
  throw new Error(
    "Recovery tool output must stay under apps/web/scripts/recovery/.work",
  );
}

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
  out: output,
  dialect: "postgresql",
  dbCredentials: { url },
});
